/*
 * Microsoft.Media.Player.exe - Windows 11 Media Player UWP Reference Decompilation (C11)
 * Package Family: Microsoft.ZuneMusic_8wekyb3d8bbwe
 * Version: 11.2409.5.0
 *
 * Self-contained C11 reference implementation covering:
 * - Win32 / UWP resource, dialog, menu, accelerator, and control IDs
 * - Mica sidebar navigation (Home, Music library, Video library, Play queue, Playlists, Settings)
 * - Music library sub-views (Songs, Albums, Artists), Video library, Play queue, Playlists
 * - Full-stage Now Playing view with album art and live visualizer bars
 * - Bottom transport bar (Shuffle, Prev, Play/Pause, Next, Repeat, Seek bar, Volume slider, Mute, Speed)
 * - 5-band graphic equalizer drawer with presets and track properties modal
 * - Exact layout geometry, hit-testing, timer playback tick, and WndProc command/input dispatch
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

/* -------------------------------------------------------------------------
 * PE / MSIX Package Metadata & Window Classes
 * ------------------------------------------------------------------------- */

#define MP_PE_FILE_NAME          "Microsoft.Media.Player.exe"
#define MP_PACKAGE_FAMILY        "Microsoft.ZuneMusic_8wekyb3d8bbwe"
#define MP_APP_VERSION           "11.2409.5.0"
#define MP_MAIN_WND_CLASS        "ApplicationFrameWindow"
#define MP_CORE_WND_CLASS        "Windows.UI.Core.CoreWindow"
#define MP_XAML_ISLAND_CLASS     "Windows.UI.Composition.DesktopWindowContentBridge"

/* -------------------------------------------------------------------------
 * Dialog, Menu, and Accelerator Resource IDs
 * ------------------------------------------------------------------------- */

#define IDD_MP_MAIN              100U
#define IDD_MP_EQUALIZER         101U
#define IDD_MP_PROPERTIES        102U
#define IDD_MP_SETTINGS          103U

#define IDM_MENU_MAIN            200U
#define IDM_MENU_TRACK_CTX       201U
#define IDA_MP_ACCEL             300U

/* -------------------------------------------------------------------------
 * Win32 Message & Virtual Key Constants
 * ------------------------------------------------------------------------- */

#define WM_COMMAND               0x0111U
#define WM_KEYDOWN               0x0100U
#define WM_TIMER                 0x0113U
#define WM_LBUTTONDOWN           0x0201U
#define WM_MOUSEWHEEL            0x020AU

#define VK_ESCAPE                0x1BU
#define VK_SPACE                 0x20U
#define VK_LEFT                  0x25U
#define VK_UP                    0x26U
#define VK_RIGHT                 0x27U
#define VK_DOWN                  0x28U
#define VK_F11                   0x7AU
#define VK_MEDIA_NEXT_TRACK      0xB0U
#define VK_MEDIA_PREV_TRACK      0xB1U
#define VK_MEDIA_STOP            0xB2U
#define VK_MEDIA_PLAY_PAUSE      0xB3U
#define VK_KEY_E                 0x45U
#define VK_KEY_H                 0x48U
#define VK_KEY_M                 0x4DU
#define VK_KEY_P                 0x50U
#define VK_KEY_Q                 0x51U
#define VK_KEY_R                 0x52U

/* -------------------------------------------------------------------------
 * Control & Command IDs
 * ------------------------------------------------------------------------- */

#define ID_OK                    1U
#define ID_CANCEL                2U

/* Sidebar navigation controls */
#define ID_NAV_TOGGLE            1001U
#define ID_NAV_HOME              1002U
#define ID_NAV_MUSIC             1003U
#define ID_NAV_VIDEO             1004U
#define ID_NAV_QUEUE             1005U
#define ID_NAV_PLAYLISTS         1006U
#define ID_NAV_SETTINGS          1007U
#define ID_SEARCH_BOX            1008U

/* Music sub-tabs & header actions */
#define ID_SUBTAB_SONGS          1101U
#define ID_SUBTAB_ALBUMS         1102U
#define ID_SUBTAB_ARTISTS        1103U
#define ID_ACT_PLAY_ALL          1104U
#define ID_ACT_SHUFFLE_ALL       1105U
#define ID_ACT_THEME_TOGGLE      1106U
#define ID_ACT_PROPERTIES        1107U
#define ID_QUEUE_CLEAR           1108U
#define ID_QUEUE_RESTORE         1109U

/* Transport bar controls */
#define ID_TB_NOW_PLAYING        1201U
#define ID_TB_FAVORITE           1202U
#define ID_TB_SHUFFLE            1203U
#define ID_TB_PREV               1204U
#define ID_TB_PLAY_PAUSE         1205U
#define ID_TB_NEXT               1206U
#define ID_TB_REPEAT             1207U
#define ID_TB_SPEED              1208U
#define ID_TB_EQUALIZER          1209U
#define ID_TB_MUTE               1210U
#define ID_TB_FULLSCREEN         1211U
#define ID_SEEK_BAR              1212U
#define ID_VOLUME_SLIDER         1213U

/* Equalizer drawer controls */
#define ID_EQ_TOGGLE             1301U
#define ID_EQ_PRESET_FLAT        1302U
#define ID_EQ_PRESET_ROCK        1303U
#define ID_EQ_PRESET_POP         1304U
#define ID_EQ_PRESET_JAZZ        1305U
#define ID_EQ_PRESET_BASS        1306U
#define ID_EQ_RESET              1307U
#define ID_EQ_CLOSE              1308U
#define ID_EQ_BAND_INC_BASE      1320U
#define ID_EQ_BAND_DEC_BASE      1330U

/* Properties & Settings controls */
#define ID_PROP_CLOSE            1401U
#define ID_SET_THEME_DARK        1501U
#define ID_SET_THEME_LIGHT       1502U
#define ID_SET_VISUALIZER        1503U
#define ID_SET_AUTOPLAY          1504U
#define ID_SET_CLOSE             1505U

/* Dynamic list / card item ID bases */
#define ID_TRACK_ITEM_BASE       2000U
#define ID_VIDEO_ITEM_BASE       2100U
#define ID_QUEUE_ITEM_BASE       2200U
#define ID_PLAYLIST_ITEM_BASE    2300U
#define ID_RECENT_ITEM_BASE      2400U

/* -------------------------------------------------------------------------
 * Layout Constants
 * ------------------------------------------------------------------------- */

#define MP_MAX_TRACKS            16
#define MP_MAX_VIDEOS            8
#define MP_MAX_PLAYLISTS         6
#define MP_MAX_QUEUE             16
#define MP_EQ_BANDS              5

#define MP_TITLEBAR_H            32
#define MP_HEADER_H              56
#define MP_SIDEBAR_W_EXPANDED    236
#define MP_SIDEBAR_W_COLLAPSED   52
#define MP_EQ_DRAWER_W           260
#define MP_TRANSPORT_H           92
#define MP_SEEKBAR_H             16

#define MP_TRACK_ROW_H           44
#define MP_CARD_W                168
#define MP_CARD_H                192
#define MP_VIDEO_TILE_W          204
#define MP_VIDEO_TILE_H          148
#define MP_CONTENT_PAD           20
#define MP_GRID_GAP              14

#define MP_VOLUME_MIN            0
#define MP_VOLUME_MAX            100
#define MP_VOLUME_DEFAULT        75
#define MP_VOLUME_STEP           5
#define MP_SEEK_STEP_MS          5000
#define MP_PREV_RESTART_MS       3000

#define MP_EQ_DB_MIN             (-12)
#define MP_EQ_DB_MAX             12

/* -------------------------------------------------------------------------
 * Enumerations & Data Structures
 * ------------------------------------------------------------------------- */

typedef enum MpSection {
    MP_SECTION_HOME = 0,
    MP_SECTION_MUSIC = 1,
    MP_SECTION_VIDEO = 2,
    MP_SECTION_QUEUE = 3,
    MP_SECTION_PLAYLISTS = 4,
    MP_SECTION_SETTINGS = 5
} MpSection;

typedef enum MpMusicSubTab {
    MP_MUSIC_SONGS = 0,
    MP_MUSIC_ALBUMS = 1,
    MP_MUSIC_ARTISTS = 2
} MpMusicSubTab;

typedef enum MpRepeatMode {
    MP_REPEAT_OFF = 0,
    MP_REPEAT_ALL = 1,
    MP_REPEAT_ONE = 2
} MpRepeatMode;

typedef enum MpTheme {
    MP_THEME_DARK = 0,
    MP_THEME_LIGHT = 1
} MpTheme;

typedef enum MpEqPreset {
    MP_EQ_FLAT = 0,
    MP_EQ_ROCK = 1,
    MP_EQ_POP = 2,
    MP_EQ_JAZZ = 3,
    MP_EQ_BASS = 4,
    MP_EQ_CUSTOM = 5
} MpEqPreset;

typedef struct MpRect {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} MpRect;

typedef struct MpTrack {
    uint32_t id;
    const char *title;
    const char *artist;
    const char *album;
    const char *genre;
    const char *format;
    const char *path;
    uint32_t year;
    uint32_t bitrate_kbps;
    uint32_t duration_ms;
    uint32_t art_color_a;
    uint32_t art_color_b;
    uint8_t art_pattern;
    bool favorite;
} MpTrack;

typedef struct MpVideo {
    uint32_t id;
    const char *title;
    const char *resolution;
    const char *codec;
    const char *path;
    uint32_t duration_ms;
    uint32_t thumb_color_a;
    uint32_t thumb_color_b;
} MpVideo;

typedef struct MpPlaylist {
    uint32_t id;
    const char *name;
    const char *subtitle;
    uint32_t accent_color;
    uint32_t track_indices[MP_MAX_TRACKS];
    uint32_t track_count;
} MpPlaylist;

typedef struct MpLayout {
    int32_t width;
    int32_t height;
    MpRect titlebar;
    MpRect sidebar;
    MpRect header;
    MpRect content;
    MpRect eq_drawer;
    MpRect transport;
    MpRect seek_track;
    MpRect volume_track;
    MpRect art_thumb;
    MpRect now_playing_art;
    MpRect prop_modal;
} MpLayout;

typedef struct MpState {
    MpSection section;
    MpMusicSubTab music_subtab;
    MpTheme theme;
    bool sidebar_expanded;
    bool now_playing_open;
    bool eq_drawer_open;
    bool eq_enabled;
    bool properties_open;
    bool show_visualizer;
    bool autoplay_next;

    MpTrack tracks[MP_MAX_TRACKS];
    uint32_t track_count;
    MpVideo videos[MP_MAX_VIDEOS];
    uint32_t video_count;
    MpPlaylist playlists[MP_MAX_PLAYLISTS];
    uint32_t playlist_count;
    uint32_t selected_playlist;

    uint32_t queue[MP_MAX_QUEUE];
    uint32_t queue_count;
    uint32_t queue_pos;

    bool is_playing;
    bool playing_video;
    uint32_t active_video_index;
    uint32_t position_ms;
    int32_t volume;
    bool muted;
    bool shuffle;
    MpRepeatMode repeat_mode;
    uint32_t speed_index; /* 0=0.5x, 1=1.0x, 2=1.25x, 3=1.5x, 4=2.0x */

    MpEqPreset eq_preset;
    int32_t eq_bands[MP_EQ_BANDS]; /* -12..+12 dB */

    int32_t scroll_y;
    uint32_t anim_tick;
} MpState;

/* -------------------------------------------------------------------------
 * Utility Helpers
 * ------------------------------------------------------------------------- */

static int32_t mp_clamp_i32(int32_t v, int32_t lo, int32_t hi) {
    if (v < lo) {
        return lo;
    }
    if (v > hi) {
        return hi;
    }
    return v;
}

static MpRect mp_rect_make(int32_t x, int32_t y, int32_t w, int32_t h) {
    MpRect r;
    r.x = x;
    r.y = y;
    r.w = (w < 0) ? 0 : w;
    r.h = (h < 0) ? 0 : h;
    return r;
}

static bool mp_rect_contains(MpRect r, int32_t px, int32_t py) {
    return r.w > 0 && r.h > 0 &&
           px >= r.x && px < (r.x + r.w) &&
           py >= r.y && py < (r.y + r.h);
}

static uint32_t mp_speed_percent(uint32_t speed_index) {
    static const uint32_t kSpeedPct[5] = { 50U, 100U, 125U, 150U, 200U };
    return kSpeedPct[speed_index % 5U];
}

static uint32_t mp_active_duration_ms(const MpState *st) {
    if (st->playing_video && st->active_video_index < st->video_count) {
        return st->videos[st->active_video_index].duration_ms;
    }
    if (st->queue_count > 0U && st->queue_pos < st->queue_count) {
        uint32_t tidx = st->queue[st->queue_pos];
        if (tidx < st->track_count) {
            return st->tracks[tidx].duration_ms;
        }
    }
    return 0U;
}

static int32_t mp_active_track_index(const MpState *st) {
    if (st->playing_video || st->queue_count == 0U || st->queue_pos >= st->queue_count) {
        return -1;
    }
    uint32_t tidx = st->queue[st->queue_pos];
    if (tidx >= st->track_count) {
        return -1;
    }
    return (int32_t)tidx;
}

/* -------------------------------------------------------------------------
 * Equalizer Presets
 * ------------------------------------------------------------------------- */

void mp_apply_eq_preset(MpState *st, MpEqPreset preset) {
    static const int32_t kPresets[5][MP_EQ_BANDS] = {
        {  0,  0,  0,  0,  0 }, /* Flat */
        {  5,  3, -1,  4,  6 }, /* Rock */
        { -1,  3,  5,  3, -1 }, /* Pop  */
        {  3,  2, -2,  3,  4 }, /* Jazz */
        {  8,  6,  1,  0,  0 }  /* Bass */
    };
    st->eq_preset = preset;
    if ((uint32_t)preset < 5U) {
        for (int32_t i = 0; i < MP_EQ_BANDS; ++i) {
            st->eq_bands[i] = kPresets[(uint32_t)preset][i];
        }
    }
}

/* -------------------------------------------------------------------------
 * Initialization & Default Sample Media Library
 * ------------------------------------------------------------------------- */

static void mp_seed_library(MpState *st) {
    static const MpTrack kTracks[8] = {
        {
            0U, "Midnight Circuit", "Aether Pulse", "Neon Horizon", "Synthwave",
            "FLAC 24-bit", "C:\\Users\\User\\Music\\Neon Horizon\\01 Midnight Circuit.flac",
            2024U, 1411U, 234000U, 0x1E3A8AU, 0x9333EAU, 0U, true
        },
        {
            1U, "Glass Rain", "Velvet Static", "Mica Reflections", "Ambient",
            "FLAC 16-bit", "C:\\Users\\User\\Music\\Mica Reflections\\02 Glass Rain.flac",
            2023U, 982U, 198000U, 0x0F766EU, 0x38BDF8U, 1U, true
        },
        {
            2U, "Cobalt Drift", "Aether Pulse", "Neon Horizon", "Synthwave",
            "FLAC 24-bit", "C:\\Users\\User\\Music\\Neon Horizon\\03 Cobalt Drift.flac",
            2024U, 1411U, 261000U, 0x1D4ED8U, 0x06B6D4U, 2U, false
        },
        {
            3U, "Sunlit Terrace", "Miro & Co.", "Morning Coffee", "Lo-Fi Jazz",
            "AAC 320k", "C:\\Users\\User\\Music\\Morning Coffee\\01 Sunlit Terrace.m4a",
            2022U, 320U, 185000U, 0xB45309U, 0xF59E0BU, 3U, true
        },
        {
            4U, "Parallel Lines", "Kestrel", "Telemetry", "Electronic",
            "MP3 320k", "C:\\Users\\User\\Music\\Telemetry\\04 Parallel Lines.mp3",
            2024U, 320U, 247000U, 0x6D28D9U, 0xEC4899U, 0U, false
        },
        {
            5U, "Harbor Fog", "Velvet Static", "Mica Reflections", "Ambient",
            "FLAC 16-bit", "C:\\Users\\User\\Music\\Mica Reflections\\05 Harbor Fog.flac",
            2023U, 940U, 212000U, 0x334155U, 0x64748BU, 1U, false
        },
        {
            6U, "Vector Sky", "Kestrel", "Telemetry", "Electronic",
            "MP3 320k", "C:\\Users\\User\\Music\\Telemetry\\07 Vector Sky.mp3",
            2024U, 320U, 226000U, 0x047857U, 0x10B981U, 2U, true
        },
        {
            7U, "Velvet Echoes", "Miro & Co.", "Morning Coffee", "Lo-Fi Jazz",
            "AAC 320k", "C:\\Users\\User\\Music\\Morning Coffee\\06 Velvet Echoes.m4a",
            2022U, 320U, 204000U, 0x9F1239U, 0xFB7185U, 3U, false
        }
    };

    static const MpVideo kVideos[4] = {
        {
            0U, "Seattle_Sunset_Timelapse.mp4", "4K UHD", "HEVC",
            "C:\\Users\\User\\Videos\\Seattle_Sunset_Timelapse.mp4",
            142000U, 0x1E293BU, 0xF97316U
        },
        {
            1U, "Fluent_Design_Demo.mp4", "1080p", "H.264",
            "C:\\Users\\User\\Videos\\Fluent_Design_Demo.mp4",
            96000U, 0x0F172AU, 0x38BDF8U
        },
        {
            2U, "Alpine_Drone_Flight.mkv", "4K UHD", "AV1",
            "C:\\Users\\User\\Videos\\Alpine_Drone_Flight.mkv",
            215000U, 0x14532DU, 0x22C55EU
        },
        {
            3U, "Synth_Live_Session.mp4", "1080p", "H.264",
            "C:\\Users\\User\\Videos\\Synth_Live_Session.mp4",
            318000U, 0x3B0764U, 0xE879F9U
        }
    };

    st->track_count = 8U;
    for (uint32_t i = 0U; i < st->track_count; ++i) {
        st->tracks[i] = kTracks[i];
        st->queue[i] = i;
    }
    st->queue_count = st->track_count;
    st->queue_pos = 0U;

    st->video_count = 4U;
    for (uint32_t i = 0U; i < st->video_count; ++i) {
        st->videos[i] = kVideos[i];
    }

    st->playlist_count = 3U;
    st->playlists[0].id = 0U;
    st->playlists[0].name = "Favorites";
    st->playlists[0].subtitle = "4 tracks - Auto collection";
    st->playlists[0].accent_color = 0xE11D48U;
    st->playlists[0].track_indices[0] = 0U;
    st->playlists[0].track_indices[1] = 1U;
    st->playlists[0].track_indices[2] = 3U;
    st->playlists[0].track_indices[3] = 6U;
    st->playlists[0].track_count = 4U;

    st->playlists[1].id = 1U;
    st->playlists[1].name = "Late Night Synth";
    st->playlists[1].subtitle = "3 tracks - High energy";
    st->playlists[1].accent_color = 0x7C3AEDU;
    st->playlists[1].track_indices[0] = 0U;
    st->playlists[1].track_indices[1] = 2U;
    st->playlists[1].track_indices[2] = 4U;
    st->playlists[1].track_count = 3U;

    st->playlists[2].id = 2U;
    st->playlists[2].name = "Deep Focus";
    st->playlists[2].subtitle = "3 tracks - Ambient & Lo-Fi";
    st->playlists[2].accent_color = 0x0EA5E9U;
    st->playlists[2].track_indices[0] = 1U;
    st->playlists[2].track_indices[1] = 3U;
    st->playlists[2].track_indices[2] = 5U;
    st->playlists[2].track_count = 3U;
}

void mp_init(MpState *st) {
    memset(st, 0, sizeof(*st));
    st->section = MP_SECTION_HOME;
    st->music_subtab = MP_MUSIC_SONGS;
    st->theme = MP_THEME_DARK;
    st->sidebar_expanded = true;
    st->now_playing_open = false;
    st->eq_drawer_open = false;
    st->eq_enabled = true;
    st->properties_open = false;
    st->show_visualizer = true;
    st->autoplay_next = true;

    st->selected_playlist = 0U;
    st->is_playing = false;
    st->playing_video = false;
    st->active_video_index = 0U;
    st->position_ms = 42000U;
    st->volume = MP_VOLUME_DEFAULT;
    st->muted = false;
    st->shuffle = false;
    st->repeat_mode = MP_REPEAT_ALL;
    st->speed_index = 1U; /* 1.0x */

    mp_apply_eq_preset(st, MP_EQ_FLAT);
    mp_seed_library(st);
}

/* -------------------------------------------------------------------------
 * Playback & Queue Control
 * ------------------------------------------------------------------------- */

void mp_play_track(MpState *st, uint32_t track_idx) {
    if (track_idx >= st->track_count) {
        return;
    }
    st->playing_video = false;
    bool found = false;
    for (uint32_t i = 0U; i < st->queue_count; ++i) {
        if (st->queue[i] == track_idx) {
            st->queue_pos = i;
            found = true;
            break;
        }
    }
    if (!found) {
        if (st->queue_count < MP_MAX_QUEUE) {
            st->queue[st->queue_count] = track_idx;
            st->queue_pos = st->queue_count;
            st->queue_count += 1U;
        } else {
            st->queue[0] = track_idx;
            st->queue_pos = 0U;
        }
    }
    st->position_ms = 0U;
    st->is_playing = true;
}

void mp_play_video(MpState *st, uint32_t video_idx) {
    if (video_idx >= st->video_count) {
        return;
    }
    st->playing_video = true;
    st->active_video_index = video_idx;
    st->position_ms = 0U;
    st->is_playing = true;
    st->now_playing_open = true;
}

void mp_load_playlist_to_queue(MpState *st, uint32_t playlist_idx, bool auto_play) {
    if (playlist_idx >= st->playlist_count) {
        return;
    }
    const MpPlaylist *pl = &st->playlists[playlist_idx];
    st->selected_playlist = playlist_idx;
    st->queue_count = 0U;
    for (uint32_t i = 0U; i < pl->track_count && i < MP_MAX_QUEUE; ++i) {
        st->queue[st->queue_count++] = pl->track_indices[i];
    }
    st->queue_pos = 0U;
    st->playing_video = false;
    st->position_ms = 0U;
    if (auto_play && st->queue_count > 0U) {
        st->is_playing = true;
    }
}

void mp_restore_all_to_queue(MpState *st) {
    st->queue_count = 0U;
    for (uint32_t i = 0U; i < st->track_count && i < MP_MAX_QUEUE; ++i) {
        st->queue[st->queue_count++] = i;
    }
    st->queue_pos = 0U;
    st->playing_video = false;
    st->position_ms = 0U;
}

void mp_next_track(MpState *st) {
    if (st->playing_video) {
        if (st->video_count > 0U) {
            st->active_video_index = (st->active_video_index + 1U) % st->video_count;
            st->position_ms = 0U;
        }
        return;
    }
    if (st->queue_count == 0U) {
        st->is_playing = false;
        st->position_ms = 0U;
        return;
    }
    if (st->shuffle && st->queue_count > 1U) {
        uint32_t step = (st->anim_tick % (st->queue_count - 1U)) + 1U;
        st->queue_pos = (st->queue_pos + step) % st->queue_count;
    } else if (st->queue_pos + 1U < st->queue_count) {
        st->queue_pos += 1U;
    } else if (st->repeat_mode == MP_REPEAT_ALL) {
        st->queue_pos = 0U;
    } else {
        st->is_playing = false;
        st->position_ms = mp_active_duration_ms(st);
        return;
    }
    st->position_ms = 0U;
}

void mp_prev_track(MpState *st) {
    if (st->position_ms > MP_PREV_RESTART_MS) {
        st->position_ms = 0U;
        return;
    }
    if (st->playing_video) {
        if (st->video_count > 0U) {
            st->active_video_index =
                (st->active_video_index == 0U) ? (st->video_count - 1U) : (st->active_video_index - 1U);
            st->position_ms = 0U;
        }
        return;
    }
    if (st->queue_count == 0U) {
        return;
    }
    if (st->queue_pos > 0U) {
        st->queue_pos -= 1U;
    } else if (st->repeat_mode == MP_REPEAT_ALL) {
        st->queue_pos = st->queue_count - 1U;
    }
    st->position_ms = 0U;
}

void mp_seek_relative(MpState *st, int32_t delta_ms) {
    uint32_t dur = mp_active_duration_ms(st);
    if (dur == 0U) {
        return;
    }
    int64_t next = (int64_t)st->position_ms + (int64_t)delta_ms;
    if (next < 0) {
        next = 0;
    }
    if (next > (int64_t)dur) {
        next = (int64_t)dur;
    }
    st->position_ms = (uint32_t)next;
}

void mp_seek_to_pixel(MpState *st, MpRect seek_track, int32_t px) {
    uint32_t dur = mp_active_duration_ms(st);
    if (dur == 0U || seek_track.w <= 0) {
        return;
    }
    int32_t rel = mp_clamp_i32(px - seek_track.x, 0, seek_track.w);
    st->position_ms = (uint32_t)(((uint64_t)rel * (uint64_t)dur) / (uint64_t)seek_track.w);
}

void mp_set_volume_from_pixel(MpState *st, MpRect vol_track, int32_t px) {
    if (vol_track.w <= 0) {
        return;
    }
    int32_t rel = mp_clamp_i32(px - vol_track.x, 0, vol_track.w);
    st->volume = (rel * MP_VOLUME_MAX) / vol_track.w;
    if (st->volume > 0) {
        st->muted = false;
    }
}

void mp_tick(MpState *st, uint32_t delta_ms) {
    st->anim_tick += 1U;
    if (!st->is_playing || delta_ms == 0U) {
        return;
    }
    uint32_t dur = mp_active_duration_ms(st);
    if (dur == 0U) {
        st->is_playing = false;
        return;
    }
    uint32_t scaled = (delta_ms * mp_speed_percent(st->speed_index)) / 100U;
    if (scaled == 0U) {
        scaled = 1U;
    }
    if (st->position_ms + scaled < dur) {
        st->position_ms += scaled;
    } else if (st->repeat_mode == MP_REPEAT_ONE) {
        st->position_ms = 0U;
    } else if (st->autoplay_next) {
        mp_next_track(st);
    } else {
        st->position_ms = dur;
        st->is_playing = false;
    }
}

/* -------------------------------------------------------------------------
 * Layout Geometry Computation
 * ------------------------------------------------------------------------- */

void mp_compute_layout(const MpState *st, int32_t width, int32_t height, MpLayout *out) {
    memset(out, 0, sizeof(*out));
    out->width = (width < 320) ? 320 : width;
    out->height = (height < 240) ? 240 : height;

    out->titlebar = mp_rect_make(0, 0, out->width, MP_TITLEBAR_H);

    int32_t transport_y = out->height - MP_TRANSPORT_H;
    out->transport = mp_rect_make(0, transport_y, out->width, MP_TRANSPORT_H);

    int32_t body_y = MP_TITLEBAR_H;
    int32_t body_h = transport_y - body_y;
    if (body_h < 0) {
        body_h = 0;
    }

    int32_t sidebar_w = 0;
    if (!st->now_playing_open) {
        sidebar_w = st->sidebar_expanded ? MP_SIDEBAR_W_EXPANDED : MP_SIDEBAR_W_COLLAPSED;
        if (sidebar_w > out->width / 2) {
            sidebar_w = MP_SIDEBAR_W_COLLAPSED;
        }
    }
    out->sidebar = mp_rect_make(0, body_y, sidebar_w, body_h);

    int32_t eq_w = st->eq_drawer_open ? MP_EQ_DRAWER_W : 0;
    if (eq_w > out->width - sidebar_w - 220) {
        eq_w = 0;
    }
    out->eq_drawer = mp_rect_make(out->width - eq_w, body_y, eq_w, body_h);

    int32_t main_x = sidebar_w;
    int32_t main_w = out->width - sidebar_w - eq_w;
    if (main_w < 0) {
        main_w = 0;
    }

    int32_t header_h = st->now_playing_open ? 44 : MP_HEADER_H;
    out->header = mp_rect_make(main_x, body_y, main_w, header_h);
    out->content = mp_rect_make(main_x, body_y + header_h, main_w, body_h - header_h);

    /* Seek bar across top of transport bar (leaving room for mm:ss labels) */
    out->seek_track = mp_rect_make(60, transport_y + 8, out->width - 120, MP_SEEKBAR_H);

    /* Mini album art thumbnail on left of transport bar */
    out->art_thumb = mp_rect_make(14, transport_y + 28, 52, 52);

    /* Volume slider on right of transport bar */
    int32_t vol_w = 96;
    int32_t vol_x = out->width - 144;
    if (vol_x < out->width / 2 + 120) {
        vol_w = 64;
        vol_x = out->width - 108;
    }
    out->volume_track = mp_rect_make(vol_x, transport_y + 48, vol_w, 16);

    /* Now Playing centered album art square */
    int32_t art_size = (out->content.h - 140);
    if (art_size > out->content.w - 80) {
        art_size = out->content.w - 80;
    }
    art_size = mp_clamp_i32(art_size, 96, 260);
    out->now_playing_art = mp_rect_make(
        out->content.x + (out->content.w - art_size) / 2,
        out->content.y + 20,
        art_size,
        art_size
    );

    /* Properties modal centered */
    int32_t pm_w = 380;
    int32_t pm_h = 280;
    if (pm_w > out->width - 32) {
        pm_w = out->width - 32;
    }
    if (pm_h > out->height - 32) {
        pm_h = out->height - 32;
    }
    out->prop_modal = mp_rect_make(
        (out->width - pm_w) / 2,
        (out->height - pm_h) / 2,
        pm_w,
        pm_h
    );
}

/* Transport button rect helper (center cluster + right cluster) */
MpRect mp_transport_button_rect(const MpLayout *lay, uint32_t cmd_id) {
    int32_t cx = lay->transport.x + lay->transport.w / 2;
    int32_t cy = lay->transport.y + 38;

    switch (cmd_id) {
    case ID_TB_SHUFFLE:
        return mp_rect_make(cx - 112, cy + 4, 32, 28);
    case ID_TB_PREV:
        return mp_rect_make(cx - 72, cy + 4, 32, 28);
    case ID_TB_PLAY_PAUSE:
        return mp_rect_make(cx - 22, cy - 2, 44, 40);
    case ID_TB_NEXT:
        return mp_rect_make(cx + 40, cy + 4, 32, 28);
    case ID_TB_REPEAT:
        return mp_rect_make(cx + 80, cy + 4, 32, 28);
    case ID_TB_FAVORITE:
        return mp_rect_make(lay->art_thumb.x + lay->art_thumb.w + 150, cy + 4, 28, 28);
    case ID_TB_SPEED:
        return mp_rect_make(lay->volume_track.x - 116, cy + 4, 36, 28);
    case ID_TB_EQUALIZER:
        return mp_rect_make(lay->volume_track.x - 74, cy + 4, 32, 28);
    case ID_TB_MUTE:
        return mp_rect_make(lay->volume_track.x - 36, cy + 4, 30, 28);
    case ID_TB_FULLSCREEN:
        return mp_rect_make(lay->volume_track.x + lay->volume_track.w + 10, cy + 4, 30, 28);
    default:
        return mp_rect_make(0, 0, 0, 0);
    }
}

MpRect mp_sidebar_item_rect(const MpLayout *lay, uint32_t index) {
    /* index 0 = toggle, 1..6 = Home, Music, Video, Queue, Playlists, Settings */
    if (lay->sidebar.w <= 0) {
        return mp_rect_make(0, 0, 0, 0);
    }
    int32_t x = lay->sidebar.x + 8;
    int32_t w = lay->sidebar.w - 16;
    if (index == 0U) {
        return mp_rect_make(x, lay->sidebar.y + 8, 36, 32);
    }
    if (index == 6U) {
        /* Settings pinned near bottom of sidebar */
        return mp_rect_make(x, lay->sidebar.y + lay->sidebar.h - 44, w, 36);
    }
    int32_t y = lay->sidebar.y + 52 + (int32_t)(index - 1U) * 40;
    return mp_rect_make(x, y, w, 36);
}

MpRect mp_track_row_rect(const MpLayout *lay, uint32_t row_index, int32_t scroll_y) {
    int32_t x = lay->content.x + MP_CONTENT_PAD;
    int32_t w = lay->content.w - MP_CONTENT_PAD * 2;
    int32_t y = lay->content.y + 12 + (int32_t)row_index * (MP_TRACK_ROW_H + 4) - scroll_y;
    return mp_rect_make(x, y, w, MP_TRACK_ROW_H);
}

MpRect mp_video_tile_rect(const MpLayout *lay, uint32_t tile_index, int32_t scroll_y) {
    int32_t avail_w = lay->content.w - MP_CONTENT_PAD * 2;
    int32_t cols = avail_w / (MP_VIDEO_TILE_W + MP_GRID_GAP);
    if (cols < 1) {
        cols = 1;
    }
    int32_t col = (int32_t)tile_index % cols;
    int32_t row = (int32_t)tile_index / cols;
    int32_t x = lay->content.x + MP_CONTENT_PAD + col * (MP_VIDEO_TILE_W + MP_GRID_GAP);
    int32_t y = lay->content.y + 12 + row * (MP_VIDEO_TILE_H + MP_GRID_GAP) - scroll_y;
    return mp_rect_make(x, y, MP_VIDEO_TILE_W, MP_VIDEO_TILE_H);
}

MpRect mp_home_card_rect(const MpLayout *lay, uint32_t card_index) {
    int32_t x = lay->content.x + MP_CONTENT_PAD + (int32_t)card_index * (MP_CARD_W + MP_GRID_GAP);
    int32_t y = lay->content.y + 38;
    return mp_rect_make(x, y, MP_CARD_W, MP_CARD_H);
}

/* -------------------------------------------------------------------------
 * Hit-Testing
 * ------------------------------------------------------------------------- */

uint32_t mp_hit_test(const MpState *st, const MpLayout *lay, int32_t px, int32_t py) {
    /* Properties modal captures clicks when open */
    if (st->properties_open) {
        MpRect close_btn = mp_rect_make(
            lay->prop_modal.x + lay->prop_modal.w - 78,
            lay->prop_modal.y + lay->prop_modal.h - 38,
            64,
            26
        );
        if (mp_rect_contains(close_btn, px, py)) {
            return ID_PROP_CLOSE;
        }
        return 0U;
    }

    /* Transport bar (highest priority at bottom) */
    if (mp_rect_contains(lay->transport, px, py)) {
        if (mp_rect_contains(lay->seek_track, px, py)) {
            return ID_SEEK_BAR;
        }
        if (mp_rect_contains(lay->volume_track, px, py)) {
            return ID_VOLUME_SLIDER;
        }
        if (mp_rect_contains(lay->art_thumb, px, py)) {
            return ID_TB_NOW_PLAYING;
        }
        static const uint32_t kTbIds[10] = {
            ID_TB_SHUFFLE, ID_TB_PREV, ID_TB_PLAY_PAUSE, ID_TB_NEXT, ID_TB_REPEAT,
            ID_TB_FAVORITE, ID_TB_SPEED, ID_TB_EQUALIZER, ID_TB_MUTE, ID_TB_FULLSCREEN
        };
        for (uint32_t i = 0U; i < 10U; ++i) {
            if (mp_rect_contains(mp_transport_button_rect(lay, kTbIds[i]), px, py)) {
                return kTbIds[i];
            }
        }
        return 0U;
    }

    /* Equalizer drawer */
    if (st->eq_drawer_open && mp_rect_contains(lay->eq_drawer, px, py)) {
        MpRect close_btn = mp_rect_make(lay->eq_drawer.x + lay->eq_drawer.w - 34, lay->eq_drawer.y + 10, 24, 24);
        if (mp_rect_contains(close_btn, px, py)) {
            return ID_EQ_CLOSE;
        }
        MpRect tog_btn = mp_rect_make(lay->eq_drawer.x + 14, lay->eq_drawer.y + 44, 90, 26);
        if (mp_rect_contains(tog_btn, px, py)) {
            return ID_EQ_TOGGLE;
        }
        MpRect rst_btn = mp_rect_make(lay->eq_drawer.x + 114, lay->eq_drawer.y + 44, 68, 26);
        if (mp_rect_contains(rst_btn, px, py)) {
            return ID_EQ_RESET;
        }
        static const uint32_t kPresetIds[5] = {
            ID_EQ_PRESET_FLAT, ID_EQ_PRESET_ROCK, ID_EQ_PRESET_POP,
            ID_EQ_PRESET_JAZZ, ID_EQ_PRESET_BASS
        };
        for (uint32_t i = 0U; i < 5U; ++i) {
            MpRect pb = mp_rect_make(lay->eq_drawer.x + 14 + (int32_t)i * 46, lay->eq_drawer.y + 80, 42, 24);
            if (mp_rect_contains(pb, px, py)) {
                return kPresetIds[i];
            }
        }
        for (uint32_t b = 0U; b < MP_EQ_BANDS; ++b) {
            int32_t bx = lay->eq_drawer.x + 18 + (int32_t)b * 46;
            MpRect inc_r = mp_rect_make(bx, lay->eq_drawer.y + 118, 36, 22);
            MpRect dec_r = mp_rect_make(bx, lay->eq_drawer.y + 236, 36, 22);
            if (mp_rect_contains(inc_r, px, py)) {
                return ID_EQ_BAND_INC_BASE + b;
            }
            if (mp_rect_contains(dec_r, px, py)) {
                return ID_EQ_BAND_DEC_BASE + b;
            }
        }
        return 0U;
    }

    /* Sidebar navigation */
    if (!st->now_playing_open && mp_rect_contains(lay->sidebar, px, py)) {
        static const uint32_t kNavIds[7] = {
            ID_NAV_TOGGLE, ID_NAV_HOME, ID_NAV_MUSIC, ID_NAV_VIDEO,
            ID_NAV_QUEUE, ID_NAV_PLAYLISTS, ID_NAV_SETTINGS
        };
        for (uint32_t i = 0U; i < 7U; ++i) {
            if (mp_rect_contains(mp_sidebar_item_rect(lay, i), px, py)) {
                return kNavIds[i];
            }
        }
        return 0U;
    }

    /* Header buttons */
    if (mp_rect_contains(lay->header, px, py)) {
        MpRect theme_btn = mp_rect_make(lay->header.x + lay->header.w - 84, lay->header.y + 12, 70, 28);
        if (mp_rect_contains(theme_btn, px, py)) {
            return ID_ACT_THEME_TOGGLE;
        }
        MpRect prop_btn = mp_rect_make(lay->header.x + lay->header.w - 166, lay->header.y + 12, 74, 28);
        if (mp_rect_contains(prop_btn, px, py)) {
            return ID_ACT_PROPERTIES;
        }
        if (st->now_playing_open) {
            MpRect back_btn = mp_rect_make(lay->header.x + 14, lay->header.y + 8, 72, 28);
            if (mp_rect_contains(back_btn, px, py)) {
                return ID_TB_NOW_PLAYING;
            }
            return 0U;
        }
        if (st->section == MP_SECTION_MUSIC) {
            MpRect play_all = mp_rect_make(lay->header.x + 170, lay->header.y + 12, 76, 28);
            MpRect shuf_all = mp_rect_make(lay->header.x + 254, lay->header.y + 12, 86, 28);
            if (mp_rect_contains(play_all, px, py)) {
                return ID_ACT_PLAY_ALL;
            }
            if (mp_rect_contains(shuf_all, px, py)) {
                return ID_ACT_SHUFFLE_ALL;
            }
        } else if (st->section == MP_SECTION_QUEUE) {
            MpRect clr = mp_rect_make(lay->header.x + 170, lay->header.y + 12, 86, 28);
            MpRect rst = mp_rect_make(lay->header.x + 264, lay->header.y + 12, 92, 28);
            if (mp_rect_contains(clr, px, py)) {
                return ID_QUEUE_CLEAR;
            }
            if (mp_rect_contains(rst, px, py)) {
                return ID_QUEUE_RESTORE;
            }
        }
        return 0U;
    }

    /* Content area */
    if (mp_rect_contains(lay->content, px, py) && !st->now_playing_open) {
        if (st->section == MP_SECTION_HOME) {
            for (uint32_t i = 0U; i < 4U && i < st->track_count; ++i) {
                if (mp_rect_contains(mp_home_card_rect(lay, i), px, py)) {
                    return ID_RECENT_ITEM_BASE + i;
                }
            }
        } else if (st->section == MP_SECTION_MUSIC) {
            /* Sub-tab bar at top of content */
            static const uint32_t kSubIds[3] = {
                ID_SUBTAB_SONGS, ID_SUBTAB_ALBUMS, ID_SUBTAB_ARTISTS
            };
            for (uint32_t t = 0U; t < 3U; ++t) {
                MpRect tr = mp_rect_make(lay->content.x + MP_CONTENT_PAD + (int32_t)t * 88, lay->content.y + 4, 80, 26);
                if (mp_rect_contains(tr, px, py)) {
                    return kSubIds[t];
                }
            }
            for (uint32_t i = 0U; i < st->track_count; ++i) {
                MpRect r = mp_track_row_rect(lay, i, st->scroll_y - 32);
                if (mp_rect_contains(r, px, py)) {
                    return ID_TRACK_ITEM_BASE + i;
                }
            }
        } else if (st->section == MP_SECTION_VIDEO) {
            for (uint32_t i = 0U; i < st->video_count; ++i) {
                if (mp_rect_contains(mp_video_tile_rect(lay, i, st->scroll_y), px, py)) {
                    return ID_VIDEO_ITEM_BASE + i;
                }
            }
        } else if (st->section == MP_SECTION_QUEUE) {
            for (uint32_t i = 0U; i < st->queue_count; ++i) {
                if (mp_rect_contains(mp_track_row_rect(lay, i, st->scroll_y), px, py)) {
                    return ID_QUEUE_ITEM_BASE + i;
                }
            }
        } else if (st->section == MP_SECTION_PLAYLISTS) {
            for (uint32_t i = 0U; i < st->playlist_count; ++i) {
                MpRect pr = mp_rect_make(
                    lay->content.x + MP_CONTENT_PAD + (int32_t)i * 184,
                    lay->content.y + 12,
                    170,
                    92
                );
                if (mp_rect_contains(pr, px, py)) {
                    return ID_PLAYLIST_ITEM_BASE + i;
                }
            }
        } else if (st->section == MP_SECTION_SETTINGS) {
            MpRect dark_r = mp_rect_make(lay->content.x + 24, lay->content.y + 48, 130, 30);
            MpRect light_r = mp_rect_make(lay->content.x + 166, lay->content.y + 48, 130, 30);
            MpRect vis_r = mp_rect_make(lay->content.x + 24, lay->content.y + 98, 220, 28);
            MpRect auto_r = mp_rect_make(lay->content.x + 24, lay->content.y + 136, 220, 28);
            if (mp_rect_contains(dark_r, px, py)) {
                return ID_SET_THEME_DARK;
            }
            if (mp_rect_contains(light_r, px, py)) {
                return ID_SET_THEME_LIGHT;
            }
            if (mp_rect_contains(vis_r, px, py)) {
                return ID_SET_VISUALIZER;
            }
            if (mp_rect_contains(auto_r, px, py)) {
                return ID_SET_AUTOPLAY;
            }
        }
    }

    return 0U;
}

/* -------------------------------------------------------------------------
 * Command Dispatch & WndProc
 * ------------------------------------------------------------------------- */

bool mp_dispatch_command(MpState *st, uint32_t cmd_id) {
    if (cmd_id >= ID_TRACK_ITEM_BASE && cmd_id < ID_TRACK_ITEM_BASE + st->track_count) {
        mp_play_track(st, cmd_id - ID_TRACK_ITEM_BASE);
        return true;
    }
    if (cmd_id >= ID_RECENT_ITEM_BASE && cmd_id < ID_RECENT_ITEM_BASE + st->track_count) {
        mp_play_track(st, cmd_id - ID_RECENT_ITEM_BASE);
        return true;
    }
    if (cmd_id >= ID_VIDEO_ITEM_BASE && cmd_id < ID_VIDEO_ITEM_BASE + st->video_count) {
        mp_play_video(st, cmd_id - ID_VIDEO_ITEM_BASE);
        return true;
    }
    if (cmd_id >= ID_QUEUE_ITEM_BASE && cmd_id < ID_QUEUE_ITEM_BASE + st->queue_count) {
        st->playing_video = false;
        st->queue_pos = cmd_id - ID_QUEUE_ITEM_BASE;
        st->position_ms = 0U;
        st->is_playing = true;
        return true;
    }
    if (cmd_id >= ID_PLAYLIST_ITEM_BASE && cmd_id < ID_PLAYLIST_ITEM_BASE + st->playlist_count) {
        mp_load_playlist_to_queue(st, cmd_id - ID_PLAYLIST_ITEM_BASE, true);
        return true;
    }
    if (cmd_id >= ID_EQ_BAND_INC_BASE && cmd_id < ID_EQ_BAND_INC_BASE + MP_EQ_BANDS) {
        uint32_t b = cmd_id - ID_EQ_BAND_INC_BASE;
        st->eq_bands[b] = mp_clamp_i32(st->eq_bands[b] + 2, MP_EQ_DB_MIN, MP_EQ_DB_MAX);
        st->eq_preset = MP_EQ_CUSTOM;
        return true;
    }
    if (cmd_id >= ID_EQ_BAND_DEC_BASE && cmd_id < ID_EQ_BAND_DEC_BASE + MP_EQ_BANDS) {
        uint32_t b = cmd_id - ID_EQ_BAND_DEC_BASE;
        st->eq_bands[b] = mp_clamp_i32(st->eq_bands[b] - 2, MP_EQ_DB_MIN, MP_EQ_DB_MAX);
        st->eq_preset = MP_EQ_CUSTOM;
        return true;
    }

    switch (cmd_id) {
    case ID_NAV_TOGGLE:
        st->sidebar_expanded = !st->sidebar_expanded;
        return true;
    case ID_NAV_HOME:
        st->section = MP_SECTION_HOME;
        st->now_playing_open = false;
        st->scroll_y = 0;
        return true;
    case ID_NAV_MUSIC:
        st->section = MP_SECTION_MUSIC;
        st->now_playing_open = false;
        st->scroll_y = 0;
        return true;
    case ID_NAV_VIDEO:
        st->section = MP_SECTION_VIDEO;
        st->now_playing_open = false;
        st->scroll_y = 0;
        return true;
    case ID_NAV_QUEUE:
        st->section = MP_SECTION_QUEUE;
        st->now_playing_open = false;
        st->scroll_y = 0;
        return true;
    case ID_NAV_PLAYLISTS:
        st->section = MP_SECTION_PLAYLISTS;
        st->now_playing_open = false;
        st->scroll_y = 0;
        return true;
    case ID_NAV_SETTINGS:
        st->section = MP_SECTION_SETTINGS;
        st->now_playing_open = false;
        st->scroll_y = 0;
        return true;

    case ID_SUBTAB_SONGS:
        st->music_subtab = MP_MUSIC_SONGS;
        return true;
    case ID_SUBTAB_ALBUMS:
        st->music_subtab = MP_MUSIC_ALBUMS;
        return true;
    case ID_SUBTAB_ARTISTS:
        st->music_subtab = MP_MUSIC_ARTISTS;
        return true;

    case ID_ACT_PLAY_ALL:
        mp_restore_all_to_queue(st);
        st->is_playing = (st->queue_count > 0U);
        return true;
    case ID_ACT_SHUFFLE_ALL:
        mp_restore_all_to_queue(st);
        st->shuffle = true;
        st->is_playing = (st->queue_count > 0U);
        return true;
    case ID_ACT_THEME_TOGGLE:
        st->theme = (st->theme == MP_THEME_DARK) ? MP_THEME_LIGHT : MP_THEME_DARK;
        return true;
    case ID_ACT_PROPERTIES:
        st->properties_open = !st->properties_open;
        return true;
    case ID_PROP_CLOSE:
        st->properties_open = false;
        return true;
    case ID_QUEUE_CLEAR:
        st->queue_count = 0U;
        st->queue_pos = 0U;
        st->is_playing = false;
        st->position_ms = 0U;
        return true;
    case ID_QUEUE_RESTORE:
        mp_restore_all_to_queue(st);
        return true;

    case ID_TB_NOW_PLAYING:
    case ID_TB_FULLSCREEN:
        st->now_playing_open = !st->now_playing_open;
        return true;
    case ID_TB_FAVORITE: {
        int32_t tidx = mp_active_track_index(st);
        if (tidx >= 0) {
            st->tracks[tidx].favorite = !st->tracks[tidx].favorite;
            return true;
        }
        return false;
    }
    case ID_TB_SHUFFLE:
        st->shuffle = !st->shuffle;
        return true;
    case ID_TB_PREV:
        mp_prev_track(st);
        return true;
    case ID_TB_PLAY_PAUSE:
        if (!st->playing_video && st->queue_count == 0U && st->track_count > 0U) {
            mp_restore_all_to_queue(st);
        }
        st->is_playing = !st->is_playing;
        return true;
    case ID_TB_NEXT:
        mp_next_track(st);
        return true;
    case ID_TB_REPEAT:
        st->repeat_mode = (MpRepeatMode)(((uint32_t)st->repeat_mode + 1U) % 3U);
        return true;
    case ID_TB_SPEED:
        st->speed_index = (st->speed_index + 1U) % 5U;
        return true;
    case ID_TB_EQUALIZER:
        st->eq_drawer_open = !st->eq_drawer_open;
        return true;
    case ID_TB_MUTE:
        st->muted = !st->muted;
        return true;

    case ID_EQ_TOGGLE:
        st->eq_enabled = !st->eq_enabled;
        return true;
    case ID_EQ_PRESET_FLAT:
        mp_apply_eq_preset(st, MP_EQ_FLAT);
        return true;
    case ID_EQ_PRESET_ROCK:
        mp_apply_eq_preset(st, MP_EQ_ROCK);
        return true;
    case ID_EQ_PRESET_POP:
        mp_apply_eq_preset(st, MP_EQ_POP);
        return true;
    case ID_EQ_PRESET_JAZZ:
        mp_apply_eq_preset(st, MP_EQ_JAZZ);
        return true;
    case ID_EQ_PRESET_BASS:
        mp_apply_eq_preset(st, MP_EQ_BASS);
        return true;
    case ID_EQ_RESET:
        mp_apply_eq_preset(st, MP_EQ_FLAT);
        return true;
    case ID_EQ_CLOSE:
        st->eq_drawer_open = false;
        return true;

    case ID_SET_THEME_DARK:
        st->theme = MP_THEME_DARK;
        return true;
    case ID_SET_THEME_LIGHT:
        st->theme = MP_THEME_LIGHT;
        return true;
    case ID_SET_VISUALIZER:
        st->show_visualizer = !st->show_visualizer;
        return true;
    case ID_SET_AUTOPLAY:
        st->autoplay_next = !st->autoplay_next;
        return true;
    case ID_SET_CLOSE:
        st->section = MP_SECTION_HOME;
        return true;

    default:
        return false;
    }
}

intptr_t mp_wnd_proc(
    MpState *st,
    uint32_t msg,
    uintptr_t wparam,
    intptr_t lparam,
    int32_t width,
    int32_t height
) {
    MpLayout lay;
    mp_compute_layout(st, width, height, &lay);

    switch (msg) {
    case WM_COMMAND:
        return mp_dispatch_command(st, (uint32_t)(wparam & 0xFFFFU)) ? 1 : 0;

    case WM_TIMER:
        mp_tick(st, (uint32_t)((wparam > 0U) ? wparam : 100U));
        return 1;

    case WM_LBUTTONDOWN: {
        int32_t px = (int16_t)(lparam & 0xFFFF);
        int32_t py = (int16_t)((lparam >> 16) & 0xFFFF);
        uint32_t hit = mp_hit_test(st, &lay, px, py);
        if (hit == ID_SEEK_BAR) {
            mp_seek_to_pixel(st, lay.seek_track, px);
            return 1;
        }
        if (hit == ID_VOLUME_SLIDER) {
            mp_set_volume_from_pixel(st, lay.volume_track, px);
            return 1;
        }
        if (hit != 0U) {
            return mp_dispatch_command(st, hit) ? 1 : 0;
        }
        return 0;
    }

    case WM_MOUSEWHEEL: {
        int16_t delta = (int16_t)((wparam >> 16) & 0xFFFFU);
        int32_t py = (int16_t)((lparam >> 16) & 0xFFFF);
        if (py >= lay.transport.y) {
            int32_t step = (delta > 0) ? MP_VOLUME_STEP : -MP_VOLUME_STEP;
            st->volume = mp_clamp_i32(st->volume + step, MP_VOLUME_MIN, MP_VOLUME_MAX);
            if (st->volume > 0) {
                st->muted = false;
            }
        } else {
            st->scroll_y = mp_clamp_i32(st->scroll_y - ((delta > 0) ? 44 : -44), 0, 480);
        }
        return 1;
    }

    case WM_KEYDOWN:
        switch ((uint32_t)wparam) {
        case VK_SPACE:
        case VK_MEDIA_PLAY_PAUSE:
        case VK_KEY_P:
            return mp_dispatch_command(st, ID_TB_PLAY_PAUSE) ? 1 : 0;
        case VK_MEDIA_NEXT_TRACK:
            return mp_dispatch_command(st, ID_TB_NEXT) ? 1 : 0;
        case VK_MEDIA_PREV_TRACK:
            return mp_dispatch_command(st, ID_TB_PREV) ? 1 : 0;
        case VK_MEDIA_STOP:
            st->is_playing = false;
            st->position_ms = 0U;
            return 1;
        case VK_LEFT:
            mp_seek_relative(st, -MP_SEEK_STEP_MS);
            return 1;
        case VK_RIGHT:
            mp_seek_relative(st, MP_SEEK_STEP_MS);
            return 1;
        case VK_UP:
            st->volume = mp_clamp_i32(st->volume + MP_VOLUME_STEP, MP_VOLUME_MIN, MP_VOLUME_MAX);
            if (st->volume > 0) {
                st->muted = false;
            }
            return 1;
        case VK_DOWN:
            st->volume = mp_clamp_i32(st->volume - MP_VOLUME_STEP, MP_VOLUME_MIN, MP_VOLUME_MAX);
            return 1;
        case VK_KEY_M:
            return mp_dispatch_command(st, ID_TB_MUTE) ? 1 : 0;
        case VK_KEY_H:
            return mp_dispatch_command(st, ID_TB_SHUFFLE) ? 1 : 0;
        case VK_KEY_R:
            return mp_dispatch_command(st, ID_TB_REPEAT) ? 1 : 0;
        case VK_KEY_E:
            return mp_dispatch_command(st, ID_TB_EQUALIZER) ? 1 : 0;
        case VK_KEY_Q:
            return mp_dispatch_command(st, ID_NAV_QUEUE) ? 1 : 0;
        case VK_F11:
            return mp_dispatch_command(st, ID_TB_FULLSCREEN) ? 1 : 0;
        case VK_ESCAPE:
            if (st->properties_open) {
                st->properties_open = false;
                return 1;
            }
            if (st->eq_drawer_open) {
                st->eq_drawer_open = false;
                return 1;
            }
            if (st->now_playing_open) {
                st->now_playing_open = false;
                return 1;
            }
            return 0;
        default:
            return 0;
        }

    default:
        return 0;
    }
}
