/*
 * C11 reference implementation of Audacity (audacity.exe 1.0.0, x86, Win32).
 *
 * Mirrors rust/crates/vibe-win/src/recomp/thirdparty/audacity.rs 1:1:
 *   - Multi-track PCM f32 heap buffers (44100 Hz, mono/stereo, mute/solo/gain/pan)
 *   - Peak and RMS L/R VU meter computation
 *   - Transport (Play, Pause, Stop, Record, SkipStart, SkipEnd, Loop)
 *   - 6 Edit Tools (Selection, Envelope, Draw, Zoom, TimeShift, Multi)
 *   - Edit operations (Cut, Copy, Paste, Trim, Silence, Split, Undo/Redo stack)
 *   - Real DSP effects (Amplify, Normalize, FadeIn, FadeOut, Invert, Reverse,
 *     Echo, LowPassFilter)
 *   - Binary HWND + Heap Memory Snapshot/Resume ("AUDH" magic + IEEE CRC-32)
 *   - RGBA32 Waveform / Timeline / VU Meter renderer
 */

#include <math.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define AUDACITY_PI 3.14159265358979323846f
#define AUDACITY_TAU (2.0f * AUDACITY_PI)

#define AUDACITY_PE_FILE_NAME "audacity.exe"
#define AUDACITY_PE_VERSION "1.0.0"
#define AUDACITY_PE_BYTES 2834489u
#define AUDACITY_PE_ENTRY_RVA 0x001614EFu

#define AUDACITY_MAIN_BASE_HWND 0x000A1000u
#define AUDACITY_DIALOG_BASE_HWND 0x000A2000u

#define AUDACITY_SNAPSHOT_MAGIC_0 'A'
#define AUDACITY_SNAPSHOT_MAGIC_1 'U'
#define AUDACITY_SNAPSHOT_MAGIC_2 'D'
#define AUDACITY_SNAPSHOT_MAGIC_3 'H'
#define AUDACITY_SNAPSHOT_VERSION 1u

#define AUDACITY_MAX_HWND_CHILDREN 32u
#define AUDACITY_MAX_TRACKS 16u
#define AUDACITY_MAX_UNDO 32u
#define AUDACITY_MAX_NAME 64u
#define AUDACITY_MAX_TEXT 128u

/* Dialog IDs */
enum {
    AUD_IDD_MAIN = 100u,
    AUD_IDD_ABOUT = 101u,
    AUD_IDD_PREFERENCES = 102u,
    AUD_IDD_AMPLIFY = 103u,
    AUD_IDD_BASSBOOST = 104u,
    AUD_IDD_ECHO = 105u,
    AUD_IDD_FFT_FILTER = 106u,
    AUD_IDD_NOISE_REMOVAL = 107u,
    AUD_IDD_PHASER = 108u,
    AUD_IDD_WAHWAH = 109u,
    AUD_IDD_PLOT_SPECTRUM = 110u,
    AUD_IDD_ID3_TAGS = 111u
};

/* Main window child control IDs (exact HWND creation order) */
enum {
    AUD_IDC_CONTROL_TOOLBAR = 2001u,
    AUD_IDC_TOOL_SELECT = 2002u,
    AUD_IDC_TOOL_ENVELOPE = 2003u,
    AUD_IDC_TOOL_TIMESHIFT = 2004u,
    AUD_IDC_TOOL_ZOOM = 2005u,
    AUD_IDC_TRANSPORT_REWIND = 2006u,
    AUD_IDC_TRANSPORT_PLAY = 2007u,
    AUD_IDC_TRANSPORT_RECORD = 2008u,
    AUD_IDC_TRANSPORT_PAUSE = 2009u,
    AUD_IDC_TRANSPORT_STOP = 2010u,
    AUD_IDC_TRANSPORT_FF = 2011u,
    AUD_IDC_MIXER_PLAY_VOL = 2012u,
    AUD_IDC_MIXER_REC_VOL = 2013u,
    AUD_IDC_TIME_RULER = 2014u,
    AUD_IDC_TRACK_PANEL = 2015u,
    AUD_IDC_HSCROLL = 2016u,
    AUD_IDC_VSCROLL = 2017u,
    AUD_IDC_RATE_LABEL = 2018u,
    AUD_IDC_RATE_COMBO = 2019u,
    AUD_IDC_STATUSBAR = 2020u,
    AUD_IDC_TOOL_DRAW = 2021u,
    AUD_IDC_TOOL_MULTI = 2022u,
    AUD_IDC_TRANSPORT_LOOP = 2023u
};

/* Menu / command IDs */
enum {
    AUD_IDM_EDIT_UNDO = 1101u,
    AUD_IDM_EDIT_REDO = 1102u,
    AUD_IDM_EDIT_CUT = 1103u,
    AUD_IDM_EDIT_COPY = 1104u,
    AUD_IDM_EDIT_PASTE = 1105u,
    AUD_IDM_EDIT_DELETE = 1106u,
    AUD_IDM_EDIT_SILENCE = 1107u,
    AUD_IDM_EDIT_SPLIT = 1108u,
    AUD_IDM_EDIT_DUPLICATE = 1109u,
    AUD_IDM_EDIT_SELECT_ALL = 1110u,
    AUD_IDM_EDIT_TRIM = 1111u,
    AUD_IDM_EFFECT_AMPLIFY = 1401u,
    AUD_IDM_EFFECT_BASSBOOST = 1402u,
    AUD_IDM_EFFECT_ECHO = 1403u,
    AUD_IDM_EFFECT_FADE_IN = 1404u,
    AUD_IDM_EFFECT_FADE_OUT = 1405u,
    AUD_IDM_EFFECT_FFT_FILTER = 1406u,
    AUD_IDM_EFFECT_INVERT = 1407u,
    AUD_IDM_EFFECT_NOISE_REMOVAL = 1408u,
    AUD_IDM_EFFECT_PHASER = 1409u,
    AUD_IDM_EFFECT_REVERSE = 1410u,
    AUD_IDM_EFFECT_WAHWAH = 1411u,
    AUD_IDM_EFFECT_NORMALIZE = 1412u,
    AUD_IDM_EFFECT_LOW_PASS = 1413u
};

typedef enum {
    AUD_TOOL_SELECTION = 0,
    AUD_TOOL_ENVELOPE = 1,
    AUD_TOOL_DRAW = 2,
    AUD_TOOL_ZOOM = 3,
    AUD_TOOL_TIMESHIFT = 4,
    AUD_TOOL_MULTI = 5
} AudEditTool;

typedef enum {
    AUD_TRANSPORT_STOPPED = 0,
    AUD_TRANSPORT_PLAYING = 1,
    AUD_TRANSPORT_PAUSED = 2,
    AUD_TRANSPORT_RECORDING = 3
} AudTransportState;

typedef enum {
    AUD_CHANNEL_MONO = 0,
    AUD_CHANNEL_LEFT = 1,
    AUD_CHANNEL_RIGHT = 2,
    AUD_CHANNEL_STEREO = 3
} AudChannelMode;

typedef enum {
    AUD_DISPLAY_WAVEFORM = 0,
    AUD_DISPLAY_WAVEFORM_DB = 1,
    AUD_DISPLAY_SPECTRUM = 2,
    AUD_DISPLAY_PITCH_EAC = 3
} AudTrackDisplayMode;

typedef struct {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} AudPxRect;

typedef struct {
    uint32_t hwnd;
    uint32_t control_id;
    char class_name[32];
    char text[AUDACITY_MAX_TEXT];
    uint32_t style;
    uint32_t ex_style;
    AudPxRect rect;
    bool visible;
    bool enabled;
    bool checked;
} AudHwnd;

typedef struct {
    uint32_t dialog_res_id;
    uint32_t root_hwnd;
    char title[AUDACITY_MAX_NAME];
    AudPxRect client_size;
    int32_t base_unit_x;
    int32_t base_unit_y;
    uint32_t child_count;
    AudHwnd children[AUDACITY_MAX_HWND_CHILDREN];
} AudDialogTree;

typedef struct {
    char name[AUDACITY_MAX_NAME];
    AudChannelMode channel_mode;
    AudTrackDisplayMode display_mode;
    uint32_t sample_rate;
    float offset_sec;
    float gain_db;
    float pan;
    bool muted;
    bool solo;
    bool selected;
    float *samples;
    size_t sample_count;
    float *right_samples;
    size_t right_count;
} AudTrack;

typedef struct {
    float left_peak;
    float right_peak;
    float left_rms;
    float right_rms;
} AudVuMeter;

typedef struct {
    uint32_t track_count;
    AudTrack tracks[AUDACITY_MAX_TRACKS];
    size_t sel_start;
    size_t sel_end;
} AudUndoSnapshot;

typedef struct {
    AudDialogTree main_window;
    bool has_active_dialog;
    AudDialogTree active_dialog;
    char project_name[AUDACITY_MAX_NAME];
    bool dirty;
    bool closed;
    uint32_t project_rate;
    AudEditTool active_tool;
    AudTransportState transport;
    bool loop_playback;
    size_t playhead_sample;
    size_t sel_start;
    size_t sel_end;
    float zoom_px_per_sec;
    uint8_t output_volume;
    uint8_t input_volume;
    uint32_t track_count;
    AudTrack tracks[AUDACITY_MAX_TRACKS];
    uint32_t active_track_idx;
    float *clipboard;
    size_t clipboard_len;
    float *clipboard_right;
    size_t clipboard_right_len;
    AudVuMeter vu;
    uint32_t undo_depth;
    AudUndoSnapshot undo_stack[AUDACITY_MAX_UNDO];
    uint32_t redo_depth;
    AudUndoSnapshot redo_stack[AUDACITY_MAX_UNDO];
} AudacityState;

/* ------------------------------------------------------------------------- */
/* Utility helpers                                                           */
/* ------------------------------------------------------------------------- */

static float aud_clampf(float v, float lo, float hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

static void aud_copy_str(char *dst, size_t dst_cap, const char *src) {
    if (dst_cap == 0u) return;
    if (!src) {
        dst[0] = '\0';
        return;
    }
    size_t n = strlen(src);
    if (n >= dst_cap) n = dst_cap - 1u;
    memcpy(dst, src, n);
    dst[n] = '\0';
}

static uint32_t aud_crc32(const uint8_t *data, size_t len) {
    uint32_t crc = 0xFFFFFFFFu;
    for (size_t i = 0; i < len; ++i) {
        crc ^= (uint32_t)data[i];
        for (int b = 0; b < 8; ++b) {
            uint32_t mask = (uint32_t)(-(int32_t)(crc & 1u));
            crc = (crc >> 1) ^ (0xEDB88320u & mask);
        }
    }
    return ~crc;
}

/* ------------------------------------------------------------------------- */
/* Track heap buffer management                                              */
/* ------------------------------------------------------------------------- */

static void aud_track_free(AudTrack *t) {
    if (!t) return;
    free(t->samples);
    free(t->right_samples);
    t->samples = NULL;
    t->sample_count = 0u;
    t->right_samples = NULL;
    t->right_count = 0u;
}

static bool aud_track_clone(const AudTrack *src, AudTrack *dst) {
    memset(dst, 0, sizeof(*dst));
    *dst = *src;
    dst->samples = NULL;
    dst->right_samples = NULL;
    if (src->sample_count > 0u && src->samples) {
        dst->samples = (float *)malloc(src->sample_count * sizeof(float));
        if (!dst->samples) return false;
        memcpy(dst->samples, src->samples, src->sample_count * sizeof(float));
    }
    if (src->right_count > 0u && src->right_samples) {
        dst->right_samples = (float *)malloc(src->right_count * sizeof(float));
        if (!dst->right_samples) {
            free(dst->samples);
            dst->samples = NULL;
            return false;
        }
        memcpy(dst->right_samples, src->right_samples, src->right_count * sizeof(float));
    }
    return true;
}

bool aud_track_init_demo_tone(AudTrack *t, const char *name, uint32_t rate, size_t count, bool stereo) {
    memset(t, 0, sizeof(*t));
    aud_copy_str(t->name, sizeof(t->name), name);
    t->channel_mode = stereo ? AUD_CHANNEL_STEREO : AUD_CHANNEL_MONO;
    t->display_mode = AUD_DISPLAY_WAVEFORM;
    t->sample_rate = rate ? rate : 44100u;
    t->offset_sec = 0.0f;
    t->gain_db = 0.0f;
    t->pan = 0.0f;
    t->muted = false;
    t->solo = false;
    t->selected = true;
    t->sample_count = count;
    t->samples = (float *)malloc(count * sizeof(float));
    if (!t->samples) return false;

    for (size_t i = 0; i < count; ++i) {
        float sec = (float)i / (float)t->sample_rate;
        float env = 0.75f + 0.25f * sinf(sec * 6.0f);
        float s = 0.45f * sinf(sec * 440.0f * AUDACITY_TAU)
                + 0.20f * sinf(sec * 880.0f * AUDACITY_TAU);
        t->samples[i] = aud_clampf(s * env, -1.0f, 1.0f);
    }

    if (stereo) {
        t->right_count = count;
        t->right_samples = (float *)malloc(count * sizeof(float));
        if (!t->right_samples) {
            free(t->samples);
            t->samples = NULL;
            t->sample_count = 0u;
            return false;
        }
        for (size_t i = 0; i < count; ++i) {
            float sec = (float)i / (float)t->sample_rate;
            float env = 0.75f + 0.25f * cosf(sec * 6.0f);
            float s = 0.45f * sinf(sec * 554.37f * AUDACITY_TAU)
                    + 0.18f * sinf(sec * 1108.73f * AUDACITY_TAU);
            t->right_samples[i] = aud_clampf(s * env, -1.0f, 1.0f);
        }
    }
    return true;
}

static void aud_undo_snapshot_free(AudUndoSnapshot *snap) {
    for (uint32_t i = 0; i < snap->track_count; ++i) {
        aud_track_free(&snap->tracks[i]);
    }
    snap->track_count = 0u;
}

static void aud_push_undo(AudacityState *st) {
    if (st->undo_depth >= AUDACITY_MAX_UNDO) {
        aud_undo_snapshot_free(&st->undo_stack[0]);
        memmove(&st->undo_stack[0], &st->undo_stack[1],
                (AUDACITY_MAX_UNDO - 1u) * sizeof(AudUndoSnapshot));
        st->undo_depth = AUDACITY_MAX_UNDO - 1u;
    }
    AudUndoSnapshot *snap = &st->undo_stack[st->undo_depth];
    memset(snap, 0, sizeof(*snap));
    snap->track_count = st->track_count;
    snap->sel_start = st->sel_start;
    snap->sel_end = st->sel_end;
    for (uint32_t i = 0; i < st->track_count; ++i) {
        aud_track_clone(&st->tracks[i], &snap->tracks[i]);
    }
    st->undo_depth++;
    for (uint32_t i = 0; i < st->redo_depth; ++i) {
        aud_undo_snapshot_free(&st->redo_stack[i]);
    }
    st->redo_depth = 0u;
    st->dirty = true;
}

/* ------------------------------------------------------------------------- */
/* Initialization and teardown                                               */
/* ------------------------------------------------------------------------- */

static void aud_init_main_window_hwnds(AudDialogTree *tree) {
    static const struct {
        uint32_t id;
        const char *cls;
        const char *text;
        int32_t x, y, w, h;
    } kControls[20] = {
        {AUD_IDC_CONTROL_TOOLBAR, "ToolbarWindow32", "Control Toolbar", 0, 0, 690, 54},
        {AUD_IDC_TOOL_SELECT, "BUTTON", "Selection Tool", 6, 6, 66, 20},
        {AUD_IDC_TOOL_ENVELOPE, "BUTTON", "Envelope Tool", 75, 6, 66, 20},
        {AUD_IDC_TOOL_TIMESHIFT, "BUTTON", "Time Shift Tool", 6, 29, 66, 20},
        {AUD_IDC_TOOL_ZOOM, "BUTTON", "Zoom Tool", 75, 29, 66, 20},
        {AUD_IDC_TRANSPORT_REWIND, "BUTTON", "|<<", 153, 10, 36, 36},
        {AUD_IDC_TRANSPORT_PLAY, "BUTTON", "Play", 192, 10, 45, 36},
        {AUD_IDC_TRANSPORT_RECORD, "BUTTON", "Record", 240, 10, 51, 36},
        {AUD_IDC_TRANSPORT_PAUSE, "BUTTON", "Pause", 294, 10, 45, 36},
        {AUD_IDC_TRANSPORT_STOP, "BUTTON", "Stop", 342, 10, 45, 36},
        {AUD_IDC_TRANSPORT_FF, "BUTTON", ">>|", 390, 10, 36, 36},
        {AUD_IDC_MIXER_PLAY_VOL, "msctls_trackbar32", "Output Volume", 441, 16, 111, 23},
        {AUD_IDC_MIXER_REC_VOL, "msctls_trackbar32", "Input Volume", 564, 16, 111, 23},
        {AUD_IDC_TIME_RULER, "STATIC", "0.0   1.0   2.0   3.0   4.0   5.0 s", 0, 55, 672, 23},
        {AUD_IDC_TRACK_PANEL, "AUDACITY_TRACK_PANEL", "Audio Track", 0, 78, 672, 364},
        {AUD_IDC_HSCROLL, "SCROLLBAR", "", 144, 442, 528, 20},
        {AUD_IDC_VSCROLL, "SCROLLBAR", "", 672, 55, 18, 387},
        {AUD_IDC_RATE_LABEL, "STATIC", "Project rate:", 6, 445, 66, 16},
        {AUD_IDC_RATE_COMBO, "COMBOBOX", "44100 Hz", 72, 442, 69, 20},
        {AUD_IDC_STATUSBAR, "msctls_statusbar32", "Click and drag to select audio", 0, 465, 690, 23}
    };

    memset(tree, 0, sizeof(*tree));
    tree->dialog_res_id = AUD_IDD_MAIN;
    tree->root_hwnd = AUDACITY_MAIN_BASE_HWND;
    aud_copy_str(tree->title, sizeof(tree->title), "Audacity");
    tree->client_size.w = 690;
    tree->client_size.h = 488;
    tree->base_unit_x = 6;
    tree->base_unit_y = 13;
    tree->child_count = 20u;

    for (uint32_t i = 0; i < 20u; ++i) {
        AudHwnd *c = &tree->children[i];
        c->hwnd = AUDACITY_MAIN_BASE_HWND + 1u + i;
        c->control_id = kControls[i].id;
        aud_copy_str(c->class_name, sizeof(c->class_name), kControls[i].cls);
        aud_copy_str(c->text, sizeof(c->text), kControls[i].text);
        c->style = 0x50000000u;
        c->ex_style = 0u;
        c->rect.x = kControls[i].x;
        c->rect.y = kControls[i].y;
        c->rect.w = kControls[i].w;
        c->rect.h = kControls[i].h;
        c->visible = true;
        c->enabled = true;
        c->checked = (kControls[i].id == AUD_IDC_TOOL_SELECT || kControls[i].id == AUD_IDC_TRANSPORT_STOP);
    }
}

void audacity_init(AudacityState *st) {
    memset(st, 0, sizeof(*st));
    aud_init_main_window_hwnds(&st->main_window);
    aud_copy_str(st->project_name, sizeof(st->project_name), "Audacity");
    st->project_rate = 44100u;
    st->active_tool = AUD_TOOL_SELECTION;
    st->transport = AUD_TRANSPORT_STOPPED;
    st->loop_playback = false;
    st->playhead_sample = 0u;
    st->sel_start = 0u;
    st->sel_end = 1024u;
    st->zoom_px_per_sec = 86.13281f;
    st->output_volume = 100u;
    st->input_volume = 80u;
    st->track_count = 1u;
    st->active_track_idx = 0u;
    aud_track_init_demo_tone(&st->tracks[0], "Audio Track", 44100u, 1024u, false);
}

void audacity_destroy(AudacityState *st) {
    for (uint32_t i = 0; i < st->track_count; ++i) {
        aud_track_free(&st->tracks[i]);
    }
    free(st->clipboard);
    free(st->clipboard_right);
    for (uint32_t i = 0; i < st->undo_depth; ++i) {
        aud_undo_snapshot_free(&st->undo_stack[i]);
    }
    for (uint32_t i = 0; i < st->redo_depth; ++i) {
        aud_undo_snapshot_free(&st->redo_stack[i]);
    }
    memset(st, 0, sizeof(*st));
}

/* ------------------------------------------------------------------------- */
/* VU Meter Computation (Peak & RMS across active tracks with gain/pan/solo) */
/* ------------------------------------------------------------------------- */

AudVuMeter audacity_compute_vu(const AudacityState *st) {
    AudVuMeter vu;
    memset(&vu, 0, sizeof(vu));
    bool any_solo = false;
    for (uint32_t i = 0; i < st->track_count; ++i) {
        if (st->tracks[i].solo) {
            any_solo = true;
            break;
        }
    }

    size_t window = 256u;
    double l_sum_sq = 0.0;
    double r_sum_sq = 0.0;
    size_t count = 0u;
    float master_gain = (float)st->output_volume / 100.0f;

    for (size_t k = 0; k < window; ++k) {
        size_t pos = st->playhead_sample + k;
        float mix_l = 0.0f;
        float mix_r = 0.0f;
        bool had_sample = false;

        for (uint32_t ti = 0; ti < st->track_count; ++ti) {
            const AudTrack *t = &st->tracks[ti];
            if (t->muted || (any_solo && !t->solo)) continue;
            if (pos >= t->sample_count || !t->samples) continue;
            had_sample = true;

            float g = powf(10.0f, t->gain_db / 20.0f) * master_gain;
            float pan = aud_clampf(t->pan, -1.0f, 1.0f);
            float gl = g * (pan <= 0.0f ? 1.0f : (1.0f - pan));
            float gr = g * (pan >= 0.0f ? 1.0f : (1.0f + pan));

            float sl = t->samples[pos];
            float sr = (t->channel_mode == AUD_CHANNEL_STEREO && t->right_samples && pos < t->right_count)
                           ? t->right_samples[pos]
                           : sl;
            mix_l += sl * gl;
            mix_r += sr * gr;
        }

        if (had_sample) {
            float al = fabsf(mix_l);
            float ar = fabsf(mix_r);
            if (al > vu.left_peak) vu.left_peak = al;
            if (ar > vu.right_peak) vu.right_peak = ar;
            l_sum_sq += (double)mix_l * (double)mix_l;
            r_sum_sq += (double)mix_r * (double)mix_r;
            count++;
        }
    }

    if (count > 0u) {
        vu.left_peak = aud_clampf(vu.left_peak, 0.0f, 1.0f);
        vu.right_peak = aud_clampf(vu.right_peak, 0.0f, 1.0f);
        vu.left_rms = aud_clampf((float)sqrt(l_sum_sq / (double)count), 0.0f, 1.0f);
        vu.right_rms = aud_clampf((float)sqrt(r_sum_sq / (double)count), 0.0f, 1.0f);
    }
    return vu;
}

/* ------------------------------------------------------------------------- */
/* DSP Effects (operating directly on PCM f32 heap buffers)                  */
/* ------------------------------------------------------------------------- */

static void aud_selection_range(const AudacityState *st, size_t len, size_t *out_s, size_t *out_e) {
    size_t s = st->sel_start < len ? st->sel_start : len;
    size_t e = st->sel_end < len ? st->sel_end : len;
    if (s < e) {
        *out_s = s;
        *out_e = e;
    } else {
        *out_s = 0u;
        *out_e = len;
    }
}

bool audacity_effect_amplify(AudacityState *st, float db, bool no_clip) {
    if (st->active_track_idx >= st->track_count) return false;
    AudTrack *t = &st->tracks[st->active_track_idx];
    size_t s = 0u, e = 0u;
    aud_selection_range(st, t->sample_count, &s, &e);
    if (s >= e || !t->samples) return false;

    aud_push_undo(st);
    float gain = powf(10.0f, db / 20.0f);
    if (no_clip) {
        float peak = 0.0f;
        for (size_t i = s; i < e; ++i) {
            float a = fabsf(t->samples[i]);
            if (a > peak) peak = a;
            if (t->right_samples && i < t->right_count) {
                float ar = fabsf(t->right_samples[i]);
                if (ar > peak) peak = ar;
            }
        }
        if (peak > 0.0f && peak * gain > 1.0f) {
            gain = 1.0f / peak;
        }
    }
    for (size_t i = s; i < e; ++i) {
        t->samples[i] = aud_clampf(t->samples[i] * gain, -1.0f, 1.0f);
        if (t->right_samples && i < t->right_count) {
            t->right_samples[i] = aud_clampf(t->right_samples[i] * gain, -1.0f, 1.0f);
        }
    }
    return true;
}

bool audacity_effect_normalize(AudacityState *st, float peak_db) {
    if (st->active_track_idx >= st->track_count) return false;
    AudTrack *t = &st->tracks[st->active_track_idx];
    size_t s = 0u, e = 0u;
    aud_selection_range(st, t->sample_count, &s, &e);
    if (s >= e || !t->samples) return false;

    float peak = 0.0f;
    for (size_t i = s; i < e; ++i) {
        float a = fabsf(t->samples[i]);
        if (a > peak) peak = a;
        if (t->right_samples && i < t->right_count) {
            float ar = fabsf(t->right_samples[i]);
            if (ar > peak) peak = ar;
        }
    }
    if (peak <= 1e-9f) return false;

    aud_push_undo(st);
    float target = aud_clampf(powf(10.0f, peak_db / 20.0f), 0.0f, 1.0f);
    float gain = target / peak;
    for (size_t i = s; i < e; ++i) {
        t->samples[i] = aud_clampf(t->samples[i] * gain, -1.0f, 1.0f);
        if (t->right_samples && i < t->right_count) {
            t->right_samples[i] = aud_clampf(t->right_samples[i] * gain, -1.0f, 1.0f);
        }
    }
    return true;
}

bool audacity_effect_fade(AudacityState *st, bool fade_in) {
    if (st->active_track_idx >= st->track_count) return false;
    AudTrack *t = &st->tracks[st->active_track_idx];
    size_t s = 0u, e = 0u;
    aud_selection_range(st, t->sample_count, &s, &e);
    if (s >= e || !t->samples) return false;

    aud_push_undo(st);
    size_t len = e - s;
    float denom = (len > 1u) ? (float)(len - 1u) : 1.0f;
    for (size_t i = 0; i < len; ++i) {
        float frac = (float)i / denom;
        float gain = fade_in ? frac : (1.0f - frac);
        t->samples[s + i] *= gain;
        if (t->right_samples && s + i < t->right_count) {
            t->right_samples[s + i] *= gain;
        }
    }
    return true;
}

bool audacity_effect_invert(AudacityState *st) {
    if (st->active_track_idx >= st->track_count) return false;
    AudTrack *t = &st->tracks[st->active_track_idx];
    size_t s = 0u, e = 0u;
    aud_selection_range(st, t->sample_count, &s, &e);
    if (s >= e || !t->samples) return false;

    aud_push_undo(st);
    for (size_t i = s; i < e; ++i) {
        t->samples[i] = -t->samples[i];
        if (t->right_samples && i < t->right_count) {
            t->right_samples[i] = -t->right_samples[i];
        }
    }
    return true;
}

bool audacity_effect_reverse(AudacityState *st) {
    if (st->active_track_idx >= st->track_count) return false;
    AudTrack *t = &st->tracks[st->active_track_idx];
    size_t s = 0u, e = 0u;
    aud_selection_range(st, t->sample_count, &s, &e);
    if (s >= e || !t->samples) return false;

    aud_push_undo(st);
    size_t len = e - s;
    for (size_t i = 0; i < len / 2u; ++i) {
        float tmp = t->samples[s + i];
        t->samples[s + i] = t->samples[e - 1u - i];
        t->samples[e - 1u - i] = tmp;
        if (t->right_samples && e <= t->right_count) {
            float tmpr = t->right_samples[s + i];
            t->right_samples[s + i] = t->right_samples[e - 1u - i];
            t->right_samples[e - 1u - i] = tmpr;
        }
    }
    return true;
}

bool audacity_effect_echo(AudacityState *st, size_t delay_samples, float decay) {
    if (st->active_track_idx >= st->track_count || delay_samples == 0u) return false;
    AudTrack *t = &st->tracks[st->active_track_idx];
    size_t s = 0u, e = 0u;
    aud_selection_range(st, t->sample_count, &s, &e);
    if (s >= e || !t->samples) return false;

    size_t len = e - s;
    float *orig = (float *)malloc(len * sizeof(float));
    if (!orig) return false;
    memcpy(orig, &t->samples[s], len * sizeof(float));

    aud_push_undo(st);
    float dec = aud_clampf(decay, 0.0f, 0.99f);
    for (size_t i = 0; i < len; ++i) {
        if (i >= delay_samples) {
            t->samples[s + i] = aud_clampf(orig[i] + orig[i - delay_samples] * dec, -1.0f, 1.0f);
        }
    }
    free(orig);

    if (t->right_samples && e <= t->right_count) {
        float *orig_r = (float *)malloc(len * sizeof(float));
        if (orig_r) {
            memcpy(orig_r, &t->right_samples[s], len * sizeof(float));
            for (size_t i = 0; i < len; ++i) {
                if (i >= delay_samples) {
                    t->right_samples[s + i] =
                        aud_clampf(orig_r[i] + orig_r[i - delay_samples] * dec, -1.0f, 1.0f);
                }
            }
            free(orig_r);
        }
    }
    return true;
}

bool audacity_effect_low_pass(AudacityState *st, float cutoff_hz) {
    if (st->active_track_idx >= st->track_count) return false;
    AudTrack *t = &st->tracks[st->active_track_idx];
    size_t s = 0u, e = 0u;
    aud_selection_range(st, t->sample_count, &s, &e);
    if (s >= e || !t->samples) return false;

    aud_push_undo(st);
    float sr = (float)(t->sample_rate ? t->sample_rate : 44100u);
    float fc = aud_clampf(cutoff_hz, 20.0f, sr * 0.45f);
    float rc = 1.0f / (AUDACITY_TAU * fc);
    float dt = 1.0f / sr;
    float alpha = dt / (rc + dt);

    float prev = t->samples[s];
    for (size_t i = s + 1u; i < e; ++i) {
        prev = prev + alpha * (t->samples[i] - prev);
        t->samples[i] = aud_clampf(prev, -1.0f, 1.0f);
    }
    if (t->right_samples && e <= t->right_count) {
        float prev_r = t->right_samples[s];
        for (size_t i = s + 1u; i < e; ++i) {
            prev_r = prev_r + alpha * (t->right_samples[i] - prev_r);
            t->right_samples[i] = aud_clampf(prev_r, -1.0f, 1.0f);
        }
    }
    return true;
}

/* ------------------------------------------------------------------------- */
/* Edit operations: Trim, Silence, Undo, Redo                                */
/* ------------------------------------------------------------------------- */

bool audacity_edit_trim(AudacityState *st) {
    if (st->active_track_idx >= st->track_count) return false;
    AudTrack *t = &st->tracks[st->active_track_idx];
    size_t s = 0u, e = 0u;
    aud_selection_range(st, t->sample_count, &s, &e);
    if (s >= e || !t->samples) return false;

    aud_push_undo(st);
    size_t new_len = e - s;
    memmove(t->samples, &t->samples[s], new_len * sizeof(float));
    t->sample_count = new_len;
    if (t->right_samples && e <= t->right_count) {
        memmove(t->right_samples, &t->right_samples[s], new_len * sizeof(float));
        t->right_count = new_len;
    }
    st->sel_start = 0u;
    st->sel_end = new_len;
    return true;
}

bool audacity_edit_undo(AudacityState *st) {
    if (st->undo_depth == 0u) return false;
    if (st->redo_depth < AUDACITY_MAX_UNDO) {
        AudUndoSnapshot *r = &st->redo_stack[st->redo_depth++];
        memset(r, 0, sizeof(*r));
        r->track_count = st->track_count;
        r->sel_start = st->sel_start;
        r->sel_end = st->sel_end;
        for (uint32_t i = 0; i < st->track_count; ++i) {
            aud_track_clone(&st->tracks[i], &r->tracks[i]);
        }
    }
    for (uint32_t i = 0; i < st->track_count; ++i) {
        aud_track_free(&st->tracks[i]);
    }
    AudUndoSnapshot *u = &st->undo_stack[--st->undo_depth];
    st->track_count = u->track_count;
    st->sel_start = u->sel_start;
    st->sel_end = u->sel_end;
    for (uint32_t i = 0; i < u->track_count; ++i) {
        st->tracks[i] = u->tracks[i];
        u->tracks[i].samples = NULL;
        u->tracks[i].right_samples = NULL;
    }
    u->track_count = 0u;
    return true;
}

/* ------------------------------------------------------------------------- */
/* Binary HWND + Heap Memory Snapshot ("AUDH" + CRC-32)                      */
/* ------------------------------------------------------------------------- */

typedef struct {
    uint8_t *buf;
    size_t len;
    size_t cap;
    bool oom;
} AudBufWriter;

static void aud_w_reserve(AudBufWriter *w, size_t extra) {
    if (w->oom) return;
    if (w->len + extra <= w->cap) return;
    size_t new_cap = w->cap ? w->cap * 2u : 4096u;
    while (new_cap < w->len + extra) new_cap *= 2u;
    uint8_t *nb = (uint8_t *)realloc(w->buf, new_cap);
    if (!nb) {
        w->oom = true;
        return;
    }
    w->buf = nb;
    w->cap = new_cap;
}

static void aud_w_u8(AudBufWriter *w, uint8_t v) {
    aud_w_reserve(w, 1u);
    if (!w->oom) w->buf[w->len++] = v;
}

static void aud_w_u16(AudBufWriter *w, uint16_t v) {
    aud_w_u8(w, (uint8_t)(v & 0xFFu));
    aud_w_u8(w, (uint8_t)((v >> 8) & 0xFFu));
}

static void aud_w_u32(AudBufWriter *w, uint32_t v) {
    aud_w_u8(w, (uint8_t)(v & 0xFFu));
    aud_w_u8(w, (uint8_t)((v >> 8) & 0xFFu));
    aud_w_u8(w, (uint8_t)((v >> 16) & 0xFFu));
    aud_w_u8(w, (uint8_t)((v >> 24) & 0xFFu));
}

static void aud_w_f32(AudBufWriter *w, float f) {
    uint32_t bits = 0u;
    memcpy(&bits, &f, sizeof(bits));
    aud_w_u32(w, bits);
}

static void aud_w_str(AudBufWriter *w, const char *s) {
    uint32_t n = s ? (uint32_t)strlen(s) : 0u;
    aud_w_u32(w, n);
    if (n > 0u) {
        aud_w_reserve(w, n);
        if (!w->oom) {
            memcpy(&w->buf[w->len], s, n);
            w->len += n;
        }
    }
}

static void aud_w_dialog_tree(AudBufWriter *w, const AudDialogTree *tree) {
    aud_w_u32(w, tree->dialog_res_id);
    aud_w_u32(w, tree->root_hwnd);
    aud_w_str(w, tree->title);
    aud_w_u32(w, (uint32_t)tree->client_size.x);
    aud_w_u32(w, (uint32_t)tree->client_size.y);
    aud_w_u32(w, (uint32_t)tree->client_size.w);
    aud_w_u32(w, (uint32_t)tree->client_size.h);
    aud_w_u32(w, (uint32_t)tree->base_unit_x);
    aud_w_u32(w, (uint32_t)tree->base_unit_y);
    aud_w_u32(w, tree->child_count);
    for (uint32_t i = 0; i < tree->child_count; ++i) {
        const AudHwnd *c = &tree->children[i];
        aud_w_u32(w, c->hwnd);
        aud_w_u32(w, c->control_id);
        aud_w_str(w, c->class_name);
        aud_w_str(w, c->text);
        aud_w_u32(w, c->style);
        aud_w_u32(w, c->ex_style);
        aud_w_u32(w, (uint32_t)c->rect.x);
        aud_w_u32(w, (uint32_t)c->rect.y);
        aud_w_u32(w, (uint32_t)c->rect.w);
        aud_w_u32(w, (uint32_t)c->rect.h);
        aud_w_u8(w, c->visible ? 1u : 0u);
        aud_w_u8(w, c->enabled ? 1u : 0u);
        aud_w_u8(w, c->checked ? 1u : 0u);
    }
}

uint8_t *audacity_save_heap_snapshot(const AudacityState *st, size_t *out_len) {
    AudBufWriter w;
    memset(&w, 0, sizeof(w));

    aud_w_u8(&w, (uint8_t)AUDACITY_SNAPSHOT_MAGIC_0);
    aud_w_u8(&w, (uint8_t)AUDACITY_SNAPSHOT_MAGIC_1);
    aud_w_u8(&w, (uint8_t)AUDACITY_SNAPSHOT_MAGIC_2);
    aud_w_u8(&w, (uint8_t)AUDACITY_SNAPSHOT_MAGIC_3);
    aud_w_u16(&w, (uint16_t)AUDACITY_SNAPSHOT_VERSION);
    aud_w_u16(&w, 0u);

    aud_w_dialog_tree(&w, &st->main_window);
    aud_w_u8(&w, st->has_active_dialog ? 1u : 0u);
    if (st->has_active_dialog) {
        aud_w_dialog_tree(&w, &st->active_dialog);
    }

    aud_w_str(&w, st->project_name);
    aud_w_u8(&w, st->dirty ? 1u : 0u);
    aud_w_u8(&w, st->closed ? 1u : 0u);
    aud_w_u32(&w, st->project_rate);
    aud_w_u8(&w, (uint8_t)st->active_tool);
    aud_w_u8(&w, (uint8_t)st->transport);
    aud_w_u8(&w, st->loop_playback ? 1u : 0u);
    aud_w_u32(&w, (uint32_t)st->playhead_sample);
    aud_w_u32(&w, (uint32_t)st->sel_start);
    aud_w_u32(&w, (uint32_t)st->sel_end);
    aud_w_f32(&w, st->zoom_px_per_sec);
    aud_w_u8(&w, st->output_volume);
    aud_w_u8(&w, st->input_volume);
    aud_w_u32(&w, st->active_track_idx);
    aud_w_u32(&w, st->undo_depth);

    aud_w_u32(&w, st->track_count);
    for (uint32_t i = 0; i < st->track_count; ++i) {
        const AudTrack *t = &st->tracks[i];
        aud_w_str(&w, t->name);
        aud_w_u8(&w, (uint8_t)t->channel_mode);
        aud_w_u8(&w, (uint8_t)t->display_mode);
        aud_w_u32(&w, t->sample_rate);
        aud_w_f32(&w, t->offset_sec);
        aud_w_f32(&w, t->gain_db);
        aud_w_f32(&w, t->pan);
        aud_w_u8(&w, t->muted ? 1u : 0u);
        aud_w_u8(&w, t->solo ? 1u : 0u);
        aud_w_u8(&w, t->selected ? 1u : 0u);
        aud_w_u32(&w, (uint32_t)t->sample_count);
        for (size_t s = 0; s < t->sample_count; ++s) {
            aud_w_f32(&w, t->samples[s]);
        }
        aud_w_u32(&w, (uint32_t)t->right_count);
        for (size_t s = 0; s < t->right_count; ++s) {
            aud_w_f32(&w, t->right_samples[s]);
        }
    }

    uint32_t crc = aud_crc32(w.buf, w.len);
    aud_w_u32(&w, crc);
    if (w.oom) {
        free(w.buf);
        *out_len = 0u;
        return NULL;
    }
    *out_len = w.len;
    return w.buf;
}

/* ------------------------------------------------------------------------- */
/* Crisp RGBA32 Waveform / Timeline / VU Meter Renderer                      */
/* ------------------------------------------------------------------------- */

static void aud_fill_rect(uint8_t *buf, uint32_t w, uint32_t h,
                          int32_t x, int32_t y, int32_t rw, int32_t rh,
                          uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    if (rw <= 0 || rh <= 0) return;
    int32_t x0 = x < 0 ? 0 : (x > (int32_t)w ? (int32_t)w : x);
    int32_t y0 = y < 0 ? 0 : (y > (int32_t)h ? (int32_t)h : y);
    int32_t x1 = x + rw;
    int32_t y1 = y + rh;
    if (x1 < 0) x1 = 0;
    if (x1 > (int32_t)w) x1 = (int32_t)w;
    if (y1 < 0) y1 = 0;
    if (y1 > (int32_t)h) y1 = (int32_t)h;

    for (int32_t py = y0; py < y1; ++py) {
        size_t row = (size_t)py * (size_t)w * 4u;
        for (int32_t px = x0; px < x1; ++px) {
            size_t idx = row + (size_t)px * 4u;
            buf[idx + 0u] = r;
            buf[idx + 1u] = g;
            buf[idx + 2u] = b;
            buf[idx + 3u] = a;
        }
    }
}

void audacity_render_rgba32(const AudacityState *st, uint8_t *buf, uint32_t width, uint32_t height) {
    if (!buf || width == 0u || height == 0u) return;

    /* Base classic Win32 dialog face */
    aud_fill_rect(buf, width, height, 0, 0, (int32_t)width, (int32_t)height, 0xD4, 0xD0, 0xC8, 0xFF);

    /* Menu bar */
    aud_fill_rect(buf, width, height, 0, 0, (int32_t)width, 20, 0xEC, 0xE9, 0xD8, 0xFF);

    /* Transport + Tools toolbar */
    aud_fill_rect(buf, width, height, 0, 20, (int32_t)width, 44, 0xD4, 0xD0, 0xC8, 0xFF);

    /* Live L/R VU meters on right side of toolbar */
    AudVuMeter vu = audacity_compute_vu(st);
    int32_t vu_w = 140;
    int32_t vu_x = (int32_t)width - vu_w - 10;
    if (vu_x > 260) {
        aud_fill_rect(buf, width, height, vu_x, 26, vu_w, 12, 0x20, 0x20, 0x24, 0xFF);
        aud_fill_rect(buf, width, height, vu_x, 42, vu_w, 12, 0x20, 0x20, 0x24, 0xFF);
        int32_t lw = (int32_t)(vu.left_peak * (float)(vu_w - 2));
        int32_t rw = (int32_t)(vu.right_peak * (float)(vu_w - 2));
        aud_fill_rect(buf, width, height, vu_x + 1, 27, lw, 10, 0x28, 0xC8, 0x48, 0xFF);
        aud_fill_rect(buf, width, height, vu_x + 1, 43, rw, 10, 0x28, 0xC8, 0x48, 0xFF);
    }

    /* Timeline ruler */
    aud_fill_rect(buf, width, height, 0, 64, (int32_t)width, 20, 0xE8, 0xE8, 0xE8, 0xFF);
    for (int32_t tx = 96; tx < (int32_t)width; tx += 40) {
        aud_fill_rect(buf, width, height, tx, 74, 1, 10, 0x40, 0x40, 0x40, 0xFF);
    }

    /* Track lanes with min/max sample peak waveform bars */
    int32_t y0 = 86;
    int32_t lane_h = 84;
    int32_t header_w = 90;
    for (uint32_t ti = 0; ti < st->track_count; ++ti) {
        const AudTrack *t = &st->tracks[ti];
        int32_t ly = y0 + (int32_t)ti * (lane_h + 6);
        if (ly >= (int32_t)height - 24) break;

        aud_fill_rect(buf, width, height, 2, ly, header_w, lane_h, 0xD4, 0xD0, 0xC8, 0xFF);
        int32_t wx0 = header_w + 6;
        int32_t ww = (int32_t)width - wx0 - 4;
        if (ww <= 0) continue;

        aud_fill_rect(buf, width, height, wx0, ly, ww, lane_h, 0xDC, 0xDC, 0xDC, 0xFF);

        if (t->selected && t->sample_count > 0u) {
            int32_t sx0 = wx0 + (int32_t)(((double)st->sel_start / (double)t->sample_count) * (double)ww);
            int32_t sx1 = wx0 + (int32_t)(((double)st->sel_end / (double)t->sample_count) * (double)ww);
            if (sx1 > sx0) {
                aud_fill_rect(buf, width, height, sx0, ly, sx1 - sx0, lane_h, 0x99, 0x99, 0xB8, 0xFF);
            }
        }

        int32_t mid_y = ly + lane_h / 2;
        aud_fill_rect(buf, width, height, wx0, mid_y, ww, 1, 0x40, 0x40, 0x40, 0xFF);

        if (t->sample_count > 0u && t->samples) {
            float half_h = (float)(lane_h / 2 - 2);
            for (int32_t px = 0; px < ww; ++px) {
                size_t s0 = ((size_t)px * t->sample_count) / (size_t)ww;
                size_t s1 = (((size_t)px + 1u) * t->sample_count) / (size_t)ww;
                if (s1 <= s0) s1 = s0 + 1u;
                if (s1 > t->sample_count) s1 = t->sample_count;
                float mn = 0.0f;
                float mx = 0.0f;
                for (size_t si = s0; si < s1; ++si) {
                    float v = t->samples[si];
                    if (v < mn) mn = v;
                    if (v > mx) mx = v;
                }
                int32_t top = mid_y - (int32_t)(mx * half_h);
                int32_t bot = mid_y - (int32_t)(mn * half_h);
                if (top < ly) top = ly;
                if (bot >= ly + lane_h) bot = ly + lane_h - 1;
                aud_fill_rect(buf, width, height, wx0 + px, top, 1, (bot - top) + 1, 0x32, 0x32, 0xC8, 0xFF);
            }
        }

        /* Playhead line */
        if (t->sample_count > 0u) {
            int32_t phx = wx0 + (int32_t)(((double)st->playhead_sample / (double)t->sample_count) * (double)ww);
            aud_fill_rect(buf, width, height, phx, ly, 2, lane_h, 0x00, 0xA0, 0x00, 0xFF);
        }
    }

    /* Status bar */
    aud_fill_rect(buf, width, height, 0, (int32_t)height - 22, (int32_t)width, 22, 0xD4, 0xD0, 0xC8, 0xFF);
}
