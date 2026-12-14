/*
 * Microsoft.Photos.exe - Windows 11 Photos UWP Reference Decompilation (C11)
 * Package Family: Microsoft.Windows.Photos_8wekyb3d8bbwe
 * Version: 2024.11070.11002.0
 *
 * Self-contained C11 reference implementation covering:
 * - Win32 / UWP resource, dialog, menu, accelerator, and control IDs
 * - Sidebar navigation (All Photos, Favorites, Folders)
 * - Viewer toolbar (Zoom, Rotate, Flip, Crop, Favorite, Filmstrip, EXIF Drawer)
 * - Crop mode with aspect ratio presets and non-destructive per-photo transforms
 * - Bottom filmstrip thumbnail bar and EXIF metadata info drawer
 * - Exact layout geometry, hit-testing, and WndProc command/input dispatch
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

/* -------------------------------------------------------------------------
 * PE / MSIX Package Metadata & Window Classes
 * ------------------------------------------------------------------------- */

#define PHOTOS_PE_FILE_NAME        "Microsoft.Photos.exe"
#define PHOTOS_PACKAGE_FAMILY      "Microsoft.Windows.Photos_8wekyb3d8bbwe"
#define PHOTOS_APP_VERSION         "2024.11070.11002.0"
#define PHOTOS_MAIN_WND_CLASS      "ApplicationFrameWindow"
#define PHOTOS_CORE_WND_CLASS      "Windows.UI.Core.CoreWindow"
#define PHOTOS_XAML_ISLAND_CLASS   "Windows.UI.Composition.DesktopWindowContentBridge"

/* -------------------------------------------------------------------------
 * Dialog, Menu, and Accelerator Resource IDs
 * ------------------------------------------------------------------------- */

#define IDD_PHOTOS_MAIN            100U
#define IDD_PHOTOS_CROP_PANEL      101U
#define IDD_PHOTOS_EXIF_DRAWER     102U
#define IDD_PHOTOS_SETTINGS        103U
#define IDD_PHOTOS_RESIZE          104U

#define IDM_MENU_MAIN              200U
#define IDM_MENU_PHOTO_CTX         201U
#define IDA_PHOTOS_ACCEL           300U

/* -------------------------------------------------------------------------
 * Win32 Message & Virtual Key Constants
 * ------------------------------------------------------------------------- */

#define WM_COMMAND                 0x0111U
#define WM_KEYDOWN                 0x0100U
#define WM_LBUTTONDOWN             0x0201U
#define WM_MOUSEWHEEL              0x020AU

#define VK_ESCAPE                  0x1BU
#define VK_SPACE                   0x20U
#define VK_LEFT                    0x25U
#define VK_RIGHT                   0x27U
#define VK_DELETE                  0x2EU
#define VK_OEM_PLUS                0xBBU
#define VK_OEM_MINUS               0xBDU
#define VK_F11                     0x7AU
#define VK_KEY_0                   0x30U
#define VK_KEY_1                   0x31U
#define VK_KEY_C                   0x43U
#define VK_KEY_F                   0x46U
#define VK_KEY_I                   0x49U
#define VK_KEY_R                   0x52U

/* -------------------------------------------------------------------------
 * Control & Command IDs
 * ------------------------------------------------------------------------- */

#define ID_OK                      1U
#define ID_CANCEL                  2U

/* Sidebar navigation controls */
#define ID_NAV_TOGGLE              1001U
#define ID_NAV_ALL_PHOTOS          1002U
#define ID_NAV_FAVORITES           1003U
#define ID_NAV_FOLDERS             1004U
#define ID_NAV_FOLDER_PICTURES     1005U
#define ID_NAV_FOLDER_CAMERA_ROLL  1006U
#define ID_NAV_FOLDER_SCREENSHOTS  1007U
#define ID_NAV_SETTINGS            1008U
#define ID_SEARCH_BOX              1009U

/* Top viewer toolbar controls */
#define ID_TB_BACK                 1101U
#define ID_TB_ZOOM_OUT             1102U
#define ID_TB_ZOOM_IN              1103U
#define ID_TB_ZOOM_FIT             1104U
#define ID_TB_ROTATE_CW            1105U
#define ID_TB_ROTATE_CCW           1106U
#define ID_TB_FLIP_H               1107U
#define ID_TB_FLIP_V               1108U
#define ID_TB_CROP_TOGGLE          1109U
#define ID_TB_FAVORITE             1110U
#define ID_TB_INFO_DRAWER          1111U
#define ID_TB_FILMSTRIP            1112U
#define ID_TB_SLIDESHOW            1113U
#define ID_TB_DELETE               1114U
#define ID_TB_THEME                1115U

/* Crop toolbar controls */
#define ID_CROP_FREE               1201U
#define ID_CROP_SQUARE             1202U
#define ID_CROP_4_3                1203U
#define ID_CROP_16_9               1204U
#define ID_CROP_ORIGINAL           1205U
#define ID_CROP_APPLY              1206U
#define ID_CROP_RESET              1207U
#define ID_CROP_CANCEL             1208U

/* Viewer prev/next chevrons */
#define ID_VIEW_PREV               1301U
#define ID_VIEW_NEXT               1302U

/* EXIF info drawer controls */
#define ID_EXIF_CLOSE              1401U
#define ID_EXIF_TITLE              1402U
#define ID_EXIF_DATE               1403U
#define ID_EXIF_DIMENSIONS         1404U
#define ID_EXIF_FILESIZE           1405U
#define ID_EXIF_CAMERA             1406U
#define ID_EXIF_LENS               1407U
#define ID_EXIF_EXPOSURE           1408U
#define ID_EXIF_LOCATION           1409U
#define ID_EXIF_PATH               1410U

/* Settings dialog controls */
#define ID_SET_THEME_DARK          1501U
#define ID_SET_THEME_LIGHT         1502U
#define ID_SET_FILMSTRIP_DEFAULT   1503U
#define ID_SET_WHEEL_ZOOM          1504U
#define ID_SET_CLOSE               1505U

/* Dynamic item ID bases */
#define ID_GALLERY_ITEM_BASE       2000U
#define ID_FILMSTRIP_ITEM_BASE     2100U

/* -------------------------------------------------------------------------
 * Layout Constants
 * ------------------------------------------------------------------------- */

#define PHOTOS_MAX_ITEMS           16
#define PHOTOS_TITLEBAR_H          32
#define PHOTOS_TOOLBAR_H           44
#define PHOTOS_SIDEBAR_W_EXPANDED  220
#define PHOTOS_SIDEBAR_W_COLLAPSED 48
#define PHOTOS_EXIF_DRAWER_W       280
#define PHOTOS_FILMSTRIP_H         72
#define PHOTOS_STATUSBAR_H         26
#define PHOTOS_CROP_BAR_H          40

#define PHOTOS_GALLERY_TILE_W      156
#define PHOTOS_GALLERY_TILE_H      124
#define PHOTOS_GALLERY_GAP         12
#define PHOTOS_GALLERY_PAD         16

#define PHOTOS_FILMSTRIP_ITEM_W    52
#define PHOTOS_FILMSTRIP_ITEM_H    52
#define PHOTOS_FILMSTRIP_GAP       8

#define PHOTOS_ZOOM_MIN            25
#define PHOTOS_ZOOM_MAX            800
#define PHOTOS_ZOOM_STEP           25
#define PHOTOS_ZOOM_DEFAULT        100

/* -------------------------------------------------------------------------
 * Enumerations & Data Structures
 * ------------------------------------------------------------------------- */

typedef enum PhotosSection {
    PHOTOS_SEC_ALL_PHOTOS = 0,
    PHOTOS_SEC_FAVORITES = 1,
    PHOTOS_SEC_FOLDERS = 2
} PhotosSection;

typedef enum PhotosFolder {
    PHOTOS_FOLDER_ALL = 0,
    PHOTOS_FOLDER_PICTURES = 1,
    PHOTOS_FOLDER_CAMERA_ROLL = 2,
    PHOTOS_FOLDER_SCREENSHOTS = 3
} PhotosFolder;

typedef enum PhotosViewMode {
    PHOTOS_VIEW_GALLERY = 0,
    PHOTOS_VIEW_SINGLE = 1
} PhotosViewMode;

typedef enum PhotosCropAspect {
    PHOTOS_CROP_FREE = 0,
    PHOTOS_CROP_SQUARE = 1,
    PHOTOS_CROP_4_3 = 2,
    PHOTOS_CROP_16_9 = 3,
    PHOTOS_CROP_ORIGINAL = 4
} PhotosCropAspect;

typedef enum PhotosTheme {
    PHOTOS_THEME_DARK = 0,
    PHOTOS_THEME_LIGHT = 1
} PhotosTheme;

typedef struct PhotosRect {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} PhotosRect;

typedef struct PhotosExif {
    const char *filename;
    const char *folder_path;
    const char *date_taken;
    int32_t width_px;
    int32_t height_px;
    uint32_t file_size_kb;
    const char *camera_make;
    const char *camera_model;
    const char *lens;
    const char *aperture;
    const char *shutter;
    uint32_t iso;
    uint32_t focal_mm;
    const char *location;
} PhotosExif;

typedef struct PhotosItem {
    uint32_t id;
    PhotosFolder folder;
    PhotosExif exif;
    bool favorite;
    bool deleted;
    int32_t rotation_deg;
    bool flip_h;
    bool flip_v;
    bool crop_applied;
    PhotosCropAspect crop_aspect;
    int32_t crop_x_pct;
    int32_t crop_y_pct;
    int32_t crop_w_pct;
    int32_t crop_h_pct;
    uint32_t preview_seed;
} PhotosItem;

typedef struct PhotosLayout {
    PhotosRect window;
    PhotosRect titlebar;
    PhotosRect toolbar;
    PhotosRect sidebar;
    PhotosRect crop_bar;
    PhotosRect exif_drawer;
    PhotosRect filmstrip;
    PhotosRect statusbar;
    PhotosRect content;
    PhotosRect photo_canvas;
    PhotosRect crop_rect;
    PhotosRect prev_btn;
    PhotosRect next_btn;
} PhotosLayout;

typedef struct PhotosState {
    PhotosItem items[PHOTOS_MAX_ITEMS];
    int32_t item_count;
    int32_t selected_index;
    PhotosSection section;
    PhotosFolder active_folder;
    PhotosViewMode view_mode;
    PhotosTheme theme;
    bool sidebar_expanded;
    bool exif_open;
    bool filmstrip_visible;
    bool crop_mode;
    PhotosCropAspect pending_crop_aspect;
    bool slideshow_active;
    bool settings_open;
    bool wheel_zooms;
    int32_t zoom_pct;
    int32_t gallery_scroll_y;
    uint32_t last_command;
} PhotosState;

/* -------------------------------------------------------------------------
 * Geometry Helpers
 * ------------------------------------------------------------------------- */

static inline bool photos_rect_contains(PhotosRect r, int32_t px, int32_t py) {
    return r.w > 0 && r.h > 0 &&
           px >= r.x && py >= r.y &&
           px < (r.x + r.w) && py < (r.y + r.h);
}

static inline int32_t photos_clamp_i32(int32_t v, int32_t lo, int32_t hi) {
    if (v < lo) {
        return lo;
    }
    if (v > hi) {
        return hi;
    }
    return v;
}

/* -------------------------------------------------------------------------
 * Library Filtering & Selection Helpers
 * ------------------------------------------------------------------------- */

bool photos_item_matches_filter(const PhotosState *st, int32_t idx) {
    if (st == NULL || idx < 0 || idx >= st->item_count) {
        return false;
    }
    const PhotosItem *it = &st->items[idx];
    if (it->deleted) {
        return false;
    }
    if (st->section == PHOTOS_SEC_FAVORITES) {
        return it->favorite;
    }
    if (st->section == PHOTOS_SEC_FOLDERS && st->active_folder != PHOTOS_FOLDER_ALL) {
        return it->folder == st->active_folder;
    }
    return true;
}

int32_t photos_visible_count(const PhotosState *st) {
    if (st == NULL) {
        return 0;
    }
    int32_t count = 0;
    for (int32_t i = 0; i < st->item_count; ++i) {
        if (photos_item_matches_filter(st, i)) {
            ++count;
        }
    }
    return count;
}

int32_t photos_visible_nth(const PhotosState *st, int32_t n) {
    if (st == NULL || n < 0) {
        return -1;
    }
    int32_t seen = 0;
    for (int32_t i = 0; i < st->item_count; ++i) {
        if (photos_item_matches_filter(st, i)) {
            if (seen == n) {
                return i;
            }
            ++seen;
        }
    }
    return -1;
}

int32_t photos_visible_position(const PhotosState *st, int32_t item_idx) {
    if (st == NULL || item_idx < 0 || item_idx >= st->item_count) {
        return -1;
    }
    int32_t pos = 0;
    for (int32_t i = 0; i < st->item_count; ++i) {
        if (photos_item_matches_filter(st, i)) {
            if (i == item_idx) {
                return pos;
            }
            ++pos;
        }
    }
    return -1;
}

static void photos_ensure_valid_selection(PhotosState *st) {
    if (st == NULL) {
        return;
    }
    if (photos_item_matches_filter(st, st->selected_index)) {
        return;
    }
    int32_t first = photos_visible_nth(st, 0);
    st->selected_index = first;
    if (first < 0) {
        st->view_mode = PHOTOS_VIEW_GALLERY;
        st->crop_mode = false;
        st->slideshow_active = false;
    }
}

static void photos_step_selection(PhotosState *st, int32_t delta) {
    if (st == NULL) {
        return;
    }
    int32_t total = photos_visible_count(st);
    if (total <= 0) {
        st->selected_index = -1;
        return;
    }
    int32_t cur_pos = photos_visible_position(st, st->selected_index);
    if (cur_pos < 0) {
        cur_pos = 0;
    }
    int32_t next_pos = (cur_pos + delta) % total;
    if (next_pos < 0) {
        next_pos += total;
    }
    st->selected_index = photos_visible_nth(st, next_pos);
}

/* -------------------------------------------------------------------------
 * Initialization with Built-in Sample Library
 * ------------------------------------------------------------------------- */

void photos_init(PhotosState *st) {
    if (st == NULL) {
        return;
    }
    memset(st, 0, sizeof(*st));

    static const PhotosItem defaults[8] = {
        {
            1U, PHOTOS_FOLDER_PICTURES,
            {
                "IMG_2024_Bloom.jpg", "C:\\Users\\User\\Pictures",
                "2024-05-14 09:42", 3840, 2160, 4120U,
                "Nikon", "Z 8", "NIKKOR Z 24-70mm f/2.8 S",
                "f/2.8", "1/500 s", 100U, 50U, "Seattle, WA"
            },
            true, false, 0, false, false, false, PHOTOS_CROP_ORIGINAL, 0, 0, 100, 100, 0x10A1U
        },
        {
            2U, PHOTOS_FOLDER_CAMERA_ROLL,
            {
                "IMG_2024_Coastline.jpg", "C:\\Users\\User\\Pictures\\Camera Roll",
                "2024-06-02 18:15", 4032, 3024, 5380U,
                "Sony", "ILCE-7M4", "FE 35mm F1.4 GM",
                "f/4.0", "1/1000 s", 200U, 35U, "Big Sur, CA"
            },
            true, false, 0, false, false, false, PHOTOS_CROP_ORIGINAL, 0, 0, 100, 100, 0x20B2U
        },
        {
            3U, PHOTOS_FOLDER_CAMERA_ROLL,
            {
                "IMG_2024_AlpinePeak.jpg", "C:\\Users\\User\\Pictures\\Camera Roll",
                "2024-07-19 07:28", 5120, 2880, 6240U,
                "Canon", "EOS R5", "RF 70-200mm f/2.8L",
                "f/5.6", "1/1250 s", 160U, 135U, "Banff, AB"
            },
            false, false, 0, false, false, false, PHOTOS_CROP_ORIGINAL, 0, 0, 100, 100, 0x30C3U
        },
        {
            4U, PHOTOS_FOLDER_SCREENSHOTS,
            {
                "Screenshot_2024-08-01.png", "C:\\Users\\User\\Pictures\\Screenshots",
                "2024-08-01 14:05", 2560, 1440, 1180U,
                "Microsoft", "Windows 11 Snipping Tool", "Screen Capture",
                "f/1.0", "1/60 s", 100U, 24U, "Local Desktop"
            },
            false, false, 0, false, false, false, PHOTOS_CROP_ORIGINAL, 0, 0, 100, 100, 0x40D4U
        },
        {
            5U, PHOTOS_FOLDER_PICTURES,
            {
                "IMG_2024_NeonRain.jpg", "C:\\Users\\User\\Pictures",
                "2024-09-11 21:50", 4000, 2667, 4890U,
                "Fujifilm", "X-T5", "XF 23mm F1.4 R LM WR",
                "f/1.4", "1/125 s", 800U, 23U, "Tokyo, JP"
            },
            true, false, 0, false, false, false, PHOTOS_CROP_ORIGINAL, 0, 0, 100, 100, 0x50E5U
        },
        {
            6U, PHOTOS_FOLDER_CAMERA_ROLL,
            {
                "IMG_2024_DesertDunes.jpg", "C:\\Users\\User\\Pictures\\Camera Roll",
                "2024-10-03 17:33", 4608, 3072, 5110U,
                "Leica", "Q3", "Summilux 28mm f/1.7 ASPH",
                "f/8.0", "1/640 s", 100U, 28U, "White Sands, NM"
            },
            false, false, 0, false, false, false, PHOTOS_CROP_ORIGINAL, 0, 0, 100, 100, 0x60F6U
        },
        {
            7U, PHOTOS_FOLDER_SCREENSHOTS,
            {
                "Screenshot_2024-10-20.png", "C:\\Users\\User\\Pictures\\Screenshots",
                "2024-10-20 11:22", 1920, 1080, 940U,
                "Microsoft", "Windows 11 Snipping Tool", "Screen Capture",
                "f/1.0", "1/60 s", 100U, 24U, "Local Desktop"
            },
            false, false, 0, false, false, false, PHOTOS_CROP_ORIGINAL, 0, 0, 100, 100, 0x7107U
        },
        {
            8U, PHOTOS_FOLDER_PICTURES,
            {
                "IMG_2024_AuroraSky.jpg", "C:\\Users\\User\\Pictures",
                "2024-11-08 23:14", 6000, 4000, 7850U,
                "Sony", "ILCE-7RM5", "FE 14mm F1.8 GM",
                "f/1.8", "6.0 s", 1600U, 14U, "Tromso, NO"
            },
            false, false, 0, false, false, false, PHOTOS_CROP_ORIGINAL, 0, 0, 100, 100, 0x8118U
        }
    };

    st->item_count = 8;
    for (int32_t i = 0; i < 8; ++i) {
        st->items[i] = defaults[i];
    }

    st->selected_index = 0;
    st->section = PHOTOS_SEC_ALL_PHOTOS;
    st->active_folder = PHOTOS_FOLDER_ALL;
    st->view_mode = PHOTOS_VIEW_GALLERY;
    st->theme = PHOTOS_THEME_DARK;
    st->sidebar_expanded = true;
    st->exif_open = false;
    st->filmstrip_visible = true;
    st->crop_mode = false;
    st->pending_crop_aspect = PHOTOS_CROP_ORIGINAL;
    st->slideshow_active = false;
    st->settings_open = false;
    st->wheel_zooms = true;
    st->zoom_pct = PHOTOS_ZOOM_DEFAULT;
    st->gallery_scroll_y = 0;
    st->last_command = 0U;
}

/* -------------------------------------------------------------------------
 * Layout Computation
 * ------------------------------------------------------------------------- */

void photos_compute_crop_rect(PhotosRect canvas, PhotosCropAspect aspect, PhotosRect *out_crop) {
    if (out_crop == NULL) {
        return;
    }
    if (canvas.w <= 8 || canvas.h <= 8) {
        *out_crop = canvas;
        return;
    }

    int32_t cw = (canvas.w * 80) / 100;
    int32_t ch = (canvas.h * 80) / 100;

    if (aspect == PHOTOS_CROP_SQUARE) {
        int32_t side = cw < ch ? cw : ch;
        cw = side;
        ch = side;
    } else if (aspect == PHOTOS_CROP_4_3) {
        if (cw * 3 > ch * 4) {
            cw = (ch * 4) / 3;
        } else {
            ch = (cw * 3) / 4;
        }
    } else if (aspect == PHOTOS_CROP_16_9) {
        if (cw * 9 > ch * 16) {
            cw = (ch * 16) / 9;
        } else {
            ch = (cw * 9) / 16;
        }
    } else if (aspect == PHOTOS_CROP_ORIGINAL) {
        cw = (canvas.w * 90) / 100;
        ch = (canvas.h * 90) / 100;
    }

    if (cw < 16) {
        cw = 16;
    }
    if (ch < 16) {
        ch = 16;
    }

    out_crop->x = canvas.x + (canvas.w - cw) / 2;
    out_crop->y = canvas.y + (canvas.h - ch) / 2;
    out_crop->w = cw;
    out_crop->h = ch;
}

void photos_compute_layout(
    const PhotosState *st,
    int32_t win_w,
    int32_t win_h,
    PhotosLayout *out
) {
    if (st == NULL || out == NULL) {
        return;
    }
    memset(out, 0, sizeof(*out));

    int32_t w = win_w < 320 ? 320 : win_w;
    int32_t h = win_h < 240 ? 240 : win_h;

    out->window.x = 0;
    out->window.y = 0;
    out->window.w = w;
    out->window.h = h;

    if (st->slideshow_active) {
        out->content = out->window;
    } else {
        out->titlebar.x = 0;
        out->titlebar.y = 0;
        out->titlebar.w = w;
        out->titlebar.h = PHOTOS_TITLEBAR_H;

        out->toolbar.x = 0;
        out->toolbar.y = PHOTOS_TITLEBAR_H;
        out->toolbar.w = w;
        out->toolbar.h = PHOTOS_TOOLBAR_H;

        out->statusbar.x = 0;
        out->statusbar.y = h - PHOTOS_STATUSBAR_H;
        out->statusbar.w = w;
        out->statusbar.h = PHOTOS_STATUSBAR_H;

        int32_t body_y = PHOTOS_TITLEBAR_H + PHOTOS_TOOLBAR_H;
        int32_t body_h = h - body_y - PHOTOS_STATUSBAR_H;
        if (body_h < 40) {
            body_h = 40;
        }

        int32_t sidebar_w = 0;
        if (st->view_mode == PHOTOS_VIEW_GALLERY) {
            sidebar_w = st->sidebar_expanded
                ? PHOTOS_SIDEBAR_W_EXPANDED
                : PHOTOS_SIDEBAR_W_COLLAPSED;
            if (sidebar_w > w / 2) {
                sidebar_w = PHOTOS_SIDEBAR_W_COLLAPSED;
            }
            out->sidebar.x = 0;
            out->sidebar.y = body_y;
            out->sidebar.w = sidebar_w;
            out->sidebar.h = body_h;
        }

        int32_t exif_w = 0;
        if (st->exif_open && (w - sidebar_w) >= (PHOTOS_EXIF_DRAWER_W + 200)) {
            exif_w = PHOTOS_EXIF_DRAWER_W;
            out->exif_drawer.x = w - exif_w;
            out->exif_drawer.y = body_y;
            out->exif_drawer.w = exif_w;
            out->exif_drawer.h = body_h;
        }

        int32_t center_x = sidebar_w;
        int32_t center_w = w - sidebar_w - exif_w;
        if (center_w < 80) {
            center_w = 80;
        }

        int32_t crop_h = 0;
        if (st->view_mode == PHOTOS_VIEW_SINGLE && st->crop_mode) {
            crop_h = PHOTOS_CROP_BAR_H;
            out->crop_bar.x = center_x;
            out->crop_bar.y = body_y;
            out->crop_bar.w = center_w;
            out->crop_bar.h = crop_h;
        }

        int32_t film_h = 0;
        if (st->view_mode == PHOTOS_VIEW_SINGLE && st->filmstrip_visible && !st->crop_mode) {
            film_h = PHOTOS_FILMSTRIP_H;
            out->filmstrip.x = center_x;
            out->filmstrip.y = body_y + body_h - film_h;
            out->filmstrip.w = center_w;
            out->filmstrip.h = film_h;
        }

        out->content.x = center_x;
        out->content.y = body_y + crop_h;
        out->content.w = center_w;
        out->content.h = body_h - crop_h - film_h;
        if (out->content.h < 40) {
            out->content.h = 40;
        }
    }

    /* Compute photo canvas & prev/next chevrons in single-photo viewer mode */
    if (st->view_mode == PHOTOS_VIEW_SINGLE &&
        st->selected_index >= 0 &&
        st->selected_index < st->item_count) {
        const PhotosItem *it = &st->items[st->selected_index];
        int32_t src_w = it->exif.width_px;
        int32_t src_h = it->exif.height_px;
        if (it->rotation_deg == 90 || it->rotation_deg == 270) {
            int32_t tmp = src_w;
            src_w = src_h;
            src_h = tmp;
        }
        if (src_w <= 0) {
            src_w = 1600;
        }
        if (src_h <= 0) {
            src_h = 900;
        }

        int32_t avail_w = out->content.w - 48;
        int32_t avail_h = out->content.h - 32;
        if (avail_w < 64) {
            avail_w = out->content.w;
        }
        if (avail_h < 64) {
            avail_h = out->content.h;
        }

        int32_t fit_w = avail_w;
        int32_t fit_h = (int32_t)(((int64_t)avail_w * src_h) / src_w);
        if (fit_h > avail_h) {
            fit_h = avail_h;
            fit_w = (int32_t)(((int64_t)avail_h * src_w) / src_h);
        }

        int32_t scaled_w = (fit_w * st->zoom_pct) / 100;
        int32_t scaled_h = (fit_h * st->zoom_pct) / 100;
        if (scaled_w < 32) {
            scaled_w = 32;
        }
        if (scaled_h < 32) {
            scaled_h = 32;
        }

        out->photo_canvas.x = out->content.x + (out->content.w - scaled_w) / 2;
        out->photo_canvas.y = out->content.y + (out->content.h - scaled_h) / 2;
        out->photo_canvas.w = scaled_w;
        out->photo_canvas.h = scaled_h;

        if (st->crop_mode) {
            photos_compute_crop_rect(out->photo_canvas, st->pending_crop_aspect, &out->crop_rect);
        }

        out->prev_btn.x = out->content.x + 12;
        out->prev_btn.y = out->content.y + (out->content.h - 44) / 2;
        out->prev_btn.w = 36;
        out->prev_btn.h = 44;

        out->next_btn.x = out->content.x + out->content.w - 48;
        out->next_btn.y = out->content.y + (out->content.h - 44) / 2;
        out->next_btn.w = 36;
        out->next_btn.h = 44;
    }
}

PhotosRect photos_compute_gallery_tile_rect(
    const PhotosLayout *lay,
    int32_t visible_index,
    int32_t scroll_y
) {
    PhotosRect r = {0, 0, 0, 0};
    if (lay == NULL || visible_index < 0 || lay->content.w <= 0) {
        return r;
    }
    int32_t usable_w = lay->content.w - (PHOTOS_GALLERY_PAD * 2);
    int32_t cols = (usable_w + PHOTOS_GALLERY_GAP) / (PHOTOS_GALLERY_TILE_W + PHOTOS_GALLERY_GAP);
    if (cols < 1) {
        cols = 1;
    }
    int32_t col = visible_index % cols;
    int32_t row = visible_index / cols;

    r.x = lay->content.x + PHOTOS_GALLERY_PAD + col * (PHOTOS_GALLERY_TILE_W + PHOTOS_GALLERY_GAP);
    r.y = lay->content.y + PHOTOS_GALLERY_PAD + 28 +
          row * (PHOTOS_GALLERY_TILE_H + PHOTOS_GALLERY_GAP) - scroll_y;
    r.w = PHOTOS_GALLERY_TILE_W;
    r.h = PHOTOS_GALLERY_TILE_H;
    return r;
}

PhotosRect photos_compute_filmstrip_item_rect(
    const PhotosLayout *lay,
    int32_t visible_index,
    int32_t visible_total
) {
    PhotosRect r = {0, 0, 0, 0};
    if (lay == NULL || visible_index < 0 || visible_total <= 0 || lay->filmstrip.w <= 0) {
        return r;
    }
    int32_t total_w = visible_total * PHOTOS_FILMSTRIP_ITEM_W +
                      (visible_total - 1) * PHOTOS_FILMSTRIP_GAP;
    int32_t start_x = lay->filmstrip.x + (lay->filmstrip.w - total_w) / 2;
    if (start_x < lay->filmstrip.x + 8) {
        start_x = lay->filmstrip.x + 8;
    }
    r.x = start_x + visible_index * (PHOTOS_FILMSTRIP_ITEM_W + PHOTOS_FILMSTRIP_GAP);
    r.y = lay->filmstrip.y + (lay->filmstrip.h - PHOTOS_FILMSTRIP_ITEM_H) / 2;
    r.w = PHOTOS_FILMSTRIP_ITEM_W;
    r.h = PHOTOS_FILMSTRIP_ITEM_H;
    return r;
}

/* -------------------------------------------------------------------------
 * Hit-Testing
 * ------------------------------------------------------------------------- */

uint32_t photos_hit_test(
    const PhotosState *st,
    const PhotosLayout *lay,
    int32_t px,
    int32_t py
) {
    if (st == NULL || lay == NULL) {
        return 0U;
    }

    if (st->slideshow_active) {
        if (photos_rect_contains(lay->prev_btn, px, py)) {
            return ID_VIEW_PREV;
        }
        if (photos_rect_contains(lay->next_btn, px, py)) {
            return ID_VIEW_NEXT;
        }
        return ID_TB_SLIDESHOW;
    }

    /* Toolbar buttons */
    if (photos_rect_contains(lay->toolbar, px, py)) {
        int32_t y0 = lay->toolbar.y + 6;
        int32_t bh = lay->toolbar.h - 12;

        if (st->view_mode == PHOTOS_VIEW_SINGLE) {
            static const struct {
                uint32_t id;
                int32_t w;
            } viewer_btns[] = {
                {ID_TB_BACK, 64},
                {ID_TB_ZOOM_OUT, 34},
                {ID_TB_ZOOM_IN, 34},
                {ID_TB_ZOOM_FIT, 56},
                {ID_TB_ROTATE_CCW, 38},
                {ID_TB_ROTATE_CW, 38},
                {ID_TB_FLIP_H, 46},
                {ID_TB_CROP_TOGGLE, 56},
                {ID_TB_FAVORITE, 40},
                {ID_TB_INFO_DRAWER, 48},
                {ID_TB_FILMSTRIP, 68},
                {ID_TB_SLIDESHOW, 46},
                {ID_TB_DELETE, 40},
                {ID_TB_THEME, 52}
            };
            int32_t cx = lay->toolbar.x + 10;
            for (size_t i = 0; i < sizeof(viewer_btns) / sizeof(viewer_btns[0]); ++i) {
                PhotosRect br = {cx, y0, viewer_btns[i].w, bh};
                if (photos_rect_contains(br, px, py)) {
                    return viewer_btns[i].id;
                }
                cx += viewer_btns[i].w + 6;
            }
        } else {
            PhotosRect nav_btn = {lay->toolbar.x + 8, y0, 34, bh};
            if (photos_rect_contains(nav_btn, px, py)) {
                return ID_NAV_TOGGLE;
            }
            PhotosRect info_btn = {lay->toolbar.x + lay->toolbar.w - 170, y0, 48, bh};
            if (photos_rect_contains(info_btn, px, py)) {
                return ID_TB_INFO_DRAWER;
            }
            PhotosRect theme_btn = {lay->toolbar.x + lay->toolbar.w - 116, y0, 52, bh};
            if (photos_rect_contains(theme_btn, px, py)) {
                return ID_TB_THEME;
            }
            PhotosRect set_btn = {lay->toolbar.x + lay->toolbar.w - 58, y0, 50, bh};
            if (photos_rect_contains(set_btn, px, py)) {
                return ID_NAV_SETTINGS;
            }
        }
    }

    /* Sidebar navigation items */
    if (photos_rect_contains(lay->sidebar, px, py)) {
        static const uint32_t nav_ids[6] = {
            ID_NAV_ALL_PHOTOS,
            ID_NAV_FAVORITES,
            ID_NAV_FOLDERS,
            ID_NAV_FOLDER_PICTURES,
            ID_NAV_FOLDER_CAMERA_ROLL,
            ID_NAV_FOLDER_SCREENSHOTS
        };
        int32_t ny = lay->sidebar.y + 10;
        for (int32_t i = 0; i < 6; ++i) {
            PhotosRect nr = {lay->sidebar.x + 6, ny, lay->sidebar.w - 12, 34};
            if (photos_rect_contains(nr, px, py)) {
                return nav_ids[i];
            }
            ny += 38;
        }
        PhotosRect set_r = {lay->sidebar.x + 6, lay->sidebar.y + lay->sidebar.h - 42, lay->sidebar.w - 12, 34};
        if (photos_rect_contains(set_r, px, py)) {
            return ID_NAV_SETTINGS;
        }
    }

    /* Crop toolbar buttons */
    if (photos_rect_contains(lay->crop_bar, px, py)) {
        static const struct {
            uint32_t id;
            int32_t w;
        } crop_btns[] = {
            {ID_CROP_FREE, 56},
            {ID_CROP_SQUARE, 46},
            {ID_CROP_4_3, 46},
            {ID_CROP_16_9, 48},
            {ID_CROP_ORIGINAL, 64},
            {ID_CROP_APPLY, 58},
            {ID_CROP_RESET, 56},
            {ID_CROP_CANCEL, 60}
        };
        int32_t cx = lay->crop_bar.x + 12;
        int32_t cy = lay->crop_bar.y + 6;
        int32_t ch = lay->crop_bar.h - 12;
        for (size_t i = 0; i < sizeof(crop_btns) / sizeof(crop_btns[0]); ++i) {
            PhotosRect br = {cx, cy, crop_btns[i].w, ch};
            if (photos_rect_contains(br, px, py)) {
                return crop_btns[i].id;
            }
            cx += crop_btns[i].w + 6;
        }
    }

    /* EXIF drawer close button */
    if (photos_rect_contains(lay->exif_drawer, px, py)) {
        PhotosRect close_r = {lay->exif_drawer.x + lay->exif_drawer.w - 34, lay->exif_drawer.y + 8, 26, 26};
        if (photos_rect_contains(close_r, px, py)) {
            return ID_EXIF_CLOSE;
        }
    }

    /* Filmstrip items */
    if (photos_rect_contains(lay->filmstrip, px, py)) {
        int32_t vis = photos_visible_count(st);
        for (int32_t i = 0; i < vis; ++i) {
            PhotosRect fr = photos_compute_filmstrip_item_rect(lay, i, vis);
            if (photos_rect_contains(fr, px, py)) {
                return ID_FILMSTRIP_ITEM_BASE + (uint32_t)i;
            }
        }
    }

    /* Single-photo prev/next chevrons */
    if (st->view_mode == PHOTOS_VIEW_SINGLE) {
        if (photos_rect_contains(lay->prev_btn, px, py)) {
            return ID_VIEW_PREV;
        }
        if (photos_rect_contains(lay->next_btn, px, py)) {
            return ID_VIEW_NEXT;
        }
    }

    /* Gallery grid tiles */
    if (st->view_mode == PHOTOS_VIEW_GALLERY && photos_rect_contains(lay->content, px, py)) {
        int32_t vis = photos_visible_count(st);
        for (int32_t i = 0; i < vis; ++i) {
            PhotosRect tr = photos_compute_gallery_tile_rect(lay, i, st->gallery_scroll_y);
            if (photos_rect_contains(tr, px, py)) {
                return ID_GALLERY_ITEM_BASE + (uint32_t)i;
            }
        }
    }

    return 0U;
}

/* -------------------------------------------------------------------------
 * Command & WndProc Dispatch
 * ------------------------------------------------------------------------- */

bool photos_dispatch_command(PhotosState *st, uint32_t cmd_id) {
    if (st == NULL || cmd_id == 0U) {
        return false;
    }
    st->last_command = cmd_id;

    /* Dynamic gallery tile selection: open photo in viewer */
    if (cmd_id >= ID_GALLERY_ITEM_BASE && cmd_id < ID_FILMSTRIP_ITEM_BASE) {
        int32_t vis_idx = (int32_t)(cmd_id - ID_GALLERY_ITEM_BASE);
        int32_t real_idx = photos_visible_nth(st, vis_idx);
        if (real_idx >= 0) {
            st->selected_index = real_idx;
            st->view_mode = PHOTOS_VIEW_SINGLE;
            st->zoom_pct = PHOTOS_ZOOM_DEFAULT;
            st->crop_mode = false;
            return true;
        }
        return false;
    }

    /* Dynamic filmstrip thumbnail selection */
    if (cmd_id >= ID_FILMSTRIP_ITEM_BASE &&
        cmd_id < (ID_FILMSTRIP_ITEM_BASE + (uint32_t)PHOTOS_MAX_ITEMS)) {
        int32_t vis_idx = (int32_t)(cmd_id - ID_FILMSTRIP_ITEM_BASE);
        int32_t real_idx = photos_visible_nth(st, vis_idx);
        if (real_idx >= 0) {
            st->selected_index = real_idx;
            st->zoom_pct = PHOTOS_ZOOM_DEFAULT;
            st->crop_mode = false;
            return true;
        }
        return false;
    }

    switch (cmd_id) {
    case ID_NAV_TOGGLE:
        st->sidebar_expanded = !st->sidebar_expanded;
        return true;

    case ID_NAV_ALL_PHOTOS:
        st->section = PHOTOS_SEC_ALL_PHOTOS;
        st->active_folder = PHOTOS_FOLDER_ALL;
        st->view_mode = PHOTOS_VIEW_GALLERY;
        st->crop_mode = false;
        st->gallery_scroll_y = 0;
        photos_ensure_valid_selection(st);
        return true;

    case ID_NAV_FAVORITES:
        st->section = PHOTOS_SEC_FAVORITES;
        st->active_folder = PHOTOS_FOLDER_ALL;
        st->view_mode = PHOTOS_VIEW_GALLERY;
        st->crop_mode = false;
        st->gallery_scroll_y = 0;
        photos_ensure_valid_selection(st);
        return true;

    case ID_NAV_FOLDERS:
        st->section = PHOTOS_SEC_FOLDERS;
        st->active_folder = PHOTOS_FOLDER_ALL;
        st->view_mode = PHOTOS_VIEW_GALLERY;
        st->crop_mode = false;
        st->gallery_scroll_y = 0;
        photos_ensure_valid_selection(st);
        return true;

    case ID_NAV_FOLDER_PICTURES:
        st->section = PHOTOS_SEC_FOLDERS;
        st->active_folder = PHOTOS_FOLDER_PICTURES;
        st->view_mode = PHOTOS_VIEW_GALLERY;
        st->crop_mode = false;
        st->gallery_scroll_y = 0;
        photos_ensure_valid_selection(st);
        return true;

    case ID_NAV_FOLDER_CAMERA_ROLL:
        st->section = PHOTOS_SEC_FOLDERS;
        st->active_folder = PHOTOS_FOLDER_CAMERA_ROLL;
        st->view_mode = PHOTOS_VIEW_GALLERY;
        st->crop_mode = false;
        st->gallery_scroll_y = 0;
        photos_ensure_valid_selection(st);
        return true;

    case ID_NAV_FOLDER_SCREENSHOTS:
        st->section = PHOTOS_SEC_FOLDERS;
        st->active_folder = PHOTOS_FOLDER_SCREENSHOTS;
        st->view_mode = PHOTOS_VIEW_GALLERY;
        st->crop_mode = false;
        st->gallery_scroll_y = 0;
        photos_ensure_valid_selection(st);
        return true;

    case ID_NAV_SETTINGS:
        st->settings_open = !st->settings_open;
        return true;

    case ID_TB_BACK:
        st->view_mode = PHOTOS_VIEW_GALLERY;
        st->crop_mode = false;
        st->slideshow_active = false;
        return true;

    case ID_TB_ZOOM_IN:
        st->zoom_pct = photos_clamp_i32(st->zoom_pct + PHOTOS_ZOOM_STEP, PHOTOS_ZOOM_MIN, PHOTOS_ZOOM_MAX);
        return true;

    case ID_TB_ZOOM_OUT:
        st->zoom_pct = photos_clamp_i32(st->zoom_pct - PHOTOS_ZOOM_STEP, PHOTOS_ZOOM_MIN, PHOTOS_ZOOM_MAX);
        return true;

    case ID_TB_ZOOM_FIT:
        st->zoom_pct = (st->zoom_pct == PHOTOS_ZOOM_DEFAULT) ? 200 : PHOTOS_ZOOM_DEFAULT;
        return true;

    case ID_TB_ROTATE_CW:
        if (st->selected_index >= 0 && st->selected_index < st->item_count) {
            PhotosItem *it = &st->items[st->selected_index];
            it->rotation_deg = (it->rotation_deg + 90) % 360;
            return true;
        }
        return false;

    case ID_TB_ROTATE_CCW:
        if (st->selected_index >= 0 && st->selected_index < st->item_count) {
            PhotosItem *it = &st->items[st->selected_index];
            it->rotation_deg = (it->rotation_deg + 270) % 360;
            return true;
        }
        return false;

    case ID_TB_FLIP_H:
        if (st->selected_index >= 0 && st->selected_index < st->item_count) {
            st->items[st->selected_index].flip_h = !st->items[st->selected_index].flip_h;
            return true;
        }
        return false;

    case ID_TB_FLIP_V:
        if (st->selected_index >= 0 && st->selected_index < st->item_count) {
            st->items[st->selected_index].flip_v = !st->items[st->selected_index].flip_v;
            return true;
        }
        return false;

    case ID_TB_CROP_TOGGLE:
        if (st->selected_index >= 0 && st->selected_index < st->item_count) {
            st->view_mode = PHOTOS_VIEW_SINGLE;
            st->crop_mode = !st->crop_mode;
            if (st->crop_mode) {
                st->pending_crop_aspect = st->items[st->selected_index].crop_aspect;
            }
            return true;
        }
        return false;

    case ID_TB_FAVORITE:
        if (st->selected_index >= 0 && st->selected_index < st->item_count) {
            st->items[st->selected_index].favorite = !st->items[st->selected_index].favorite;
            photos_ensure_valid_selection(st);
            return true;
        }
        return false;

    case ID_TB_INFO_DRAWER:
        st->exif_open = !st->exif_open;
        return true;

    case ID_EXIF_CLOSE:
        st->exif_open = false;
        return true;

    case ID_TB_FILMSTRIP:
        st->filmstrip_visible = !st->filmstrip_visible;
        return true;

    case ID_TB_SLIDESHOW:
        if (st->selected_index >= 0 && st->selected_index < st->item_count) {
            st->view_mode = PHOTOS_VIEW_SINGLE;
            st->crop_mode = false;
            st->slideshow_active = !st->slideshow_active;
            return true;
        }
        return false;

    case ID_TB_DELETE:
        if (st->selected_index >= 0 && st->selected_index < st->item_count) {
            st->items[st->selected_index].deleted = true;
            photos_ensure_valid_selection(st);
            return true;
        }
        return false;

    case ID_TB_THEME:
        st->theme = (st->theme == PHOTOS_THEME_DARK) ? PHOTOS_THEME_LIGHT : PHOTOS_THEME_DARK;
        return true;

    case ID_CROP_FREE:
        st->pending_crop_aspect = PHOTOS_CROP_FREE;
        return true;

    case ID_CROP_SQUARE:
        st->pending_crop_aspect = PHOTOS_CROP_SQUARE;
        return true;

    case ID_CROP_4_3:
        st->pending_crop_aspect = PHOTOS_CROP_4_3;
        return true;

    case ID_CROP_16_9:
        st->pending_crop_aspect = PHOTOS_CROP_16_9;
        return true;

    case ID_CROP_ORIGINAL:
        st->pending_crop_aspect = PHOTOS_CROP_ORIGINAL;
        return true;

    case ID_CROP_APPLY:
        if (st->selected_index >= 0 && st->selected_index < st->item_count) {
            PhotosItem *it = &st->items[st->selected_index];
            it->crop_applied = true;
            it->crop_aspect = st->pending_crop_aspect;
            it->crop_x_pct = 10;
            it->crop_y_pct = 10;
            it->crop_w_pct = 80;
            it->crop_h_pct = 80;
            st->crop_mode = false;
            return true;
        }
        return false;

    case ID_CROP_RESET:
        if (st->selected_index >= 0 && st->selected_index < st->item_count) {
            PhotosItem *it = &st->items[st->selected_index];
            it->rotation_deg = 0;
            it->flip_h = false;
            it->flip_v = false;
            it->crop_applied = false;
            it->crop_aspect = PHOTOS_CROP_ORIGINAL;
            it->crop_x_pct = 0;
            it->crop_y_pct = 0;
            it->crop_w_pct = 100;
            it->crop_h_pct = 100;
            st->pending_crop_aspect = PHOTOS_CROP_ORIGINAL;
            return true;
        }
        return false;

    case ID_CROP_CANCEL:
        st->crop_mode = false;
        return true;

    case ID_VIEW_PREV:
        photos_step_selection(st, -1);
        st->zoom_pct = PHOTOS_ZOOM_DEFAULT;
        st->crop_mode = false;
        return true;

    case ID_VIEW_NEXT:
        photos_step_selection(st, 1);
        st->zoom_pct = PHOTOS_ZOOM_DEFAULT;
        st->crop_mode = false;
        return true;

    case ID_SET_THEME_DARK:
        st->theme = PHOTOS_THEME_DARK;
        return true;

    case ID_SET_THEME_LIGHT:
        st->theme = PHOTOS_THEME_LIGHT;
        return true;

    case ID_SET_FILMSTRIP_DEFAULT:
        st->filmstrip_visible = !st->filmstrip_visible;
        return true;

    case ID_SET_WHEEL_ZOOM:
        st->wheel_zooms = !st->wheel_zooms;
        return true;

    case ID_SET_CLOSE:
        st->settings_open = false;
        return true;

    default:
        return false;
    }
}

intptr_t photos_wnd_proc(
    PhotosState *st,
    uint32_t msg,
    uintptr_t wparam,
    intptr_t lparam,
    int32_t win_w,
    int32_t win_h
) {
    if (st == NULL) {
        return 0;
    }

    switch (msg) {
    case WM_COMMAND:
        return photos_dispatch_command(st, (uint32_t)(wparam & 0xFFFFU)) ? 1 : 0;

    case WM_LBUTTONDOWN: {
        int32_t px = (int32_t)(int16_t)(lparam & 0xFFFF);
        int32_t py = (int32_t)(int16_t)((lparam >> 16) & 0xFFFF);
        PhotosLayout lay;
        photos_compute_layout(st, win_w, win_h, &lay);
        uint32_t hit = photos_hit_test(st, &lay, px, py);
        if (hit != 0U) {
            return photos_dispatch_command(st, hit) ? 1 : 0;
        }
        return 0;
    }

    case WM_MOUSEWHEEL: {
        int16_t delta = (int16_t)((wparam >> 16) & 0xFFFFU);
        if (st->view_mode == PHOTOS_VIEW_SINGLE) {
            if (st->wheel_zooms) {
                return photos_dispatch_command(st, delta > 0 ? ID_TB_ZOOM_IN : ID_TB_ZOOM_OUT) ? 1 : 0;
            }
            return photos_dispatch_command(st, delta > 0 ? ID_VIEW_PREV : ID_VIEW_NEXT) ? 1 : 0;
        }
        st->gallery_scroll_y = photos_clamp_i32(st->gallery_scroll_y - (delta > 0 ? 48 : -48), 0, 600);
        return 1;
    }

    case WM_KEYDOWN: {
        uint32_t vk = (uint32_t)wparam;
        switch (vk) {
        case VK_LEFT:
            return photos_dispatch_command(st, ID_VIEW_PREV) ? 1 : 0;
        case VK_RIGHT:
            return photos_dispatch_command(st, ID_VIEW_NEXT) ? 1 : 0;
        case VK_OEM_PLUS:
            return photos_dispatch_command(st, ID_TB_ZOOM_IN) ? 1 : 0;
        case VK_OEM_MINUS:
            return photos_dispatch_command(st, ID_TB_ZOOM_OUT) ? 1 : 0;
        case VK_KEY_0:
            st->zoom_pct = PHOTOS_ZOOM_DEFAULT;
            return 1;
        case VK_KEY_1:
            st->zoom_pct = 200;
            return 1;
        case VK_KEY_R:
            return photos_dispatch_command(st, ID_TB_ROTATE_CW) ? 1 : 0;
        case VK_KEY_C:
            return photos_dispatch_command(st, ID_TB_CROP_TOGGLE) ? 1 : 0;
        case VK_KEY_I:
            return photos_dispatch_command(st, ID_TB_INFO_DRAWER) ? 1 : 0;
        case VK_KEY_F:
            return photos_dispatch_command(st, ID_TB_FILMSTRIP) ? 1 : 0;
        case VK_SPACE:
            return photos_dispatch_command(st, ID_TB_FAVORITE) ? 1 : 0;
        case VK_DELETE:
            return photos_dispatch_command(st, ID_TB_DELETE) ? 1 : 0;
        case VK_F11:
            return photos_dispatch_command(st, ID_TB_SLIDESHOW) ? 1 : 0;
        case VK_ESCAPE:
            if (st->slideshow_active) {
                st->slideshow_active = false;
                return 1;
            }
            if (st->crop_mode) {
                st->crop_mode = false;
                return 1;
            }
            if (st->settings_open) {
                st->settings_open = false;
                return 1;
            }
            if (st->view_mode == PHOTOS_VIEW_SINGLE) {
                st->view_mode = PHOTOS_VIEW_GALLERY;
                return 1;
            }
            return 0;
        default:
            return 0;
        }
    }

    default:
        return 0;
    }
}
