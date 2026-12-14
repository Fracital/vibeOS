/*
 * Windows 11 Sticky Notes UWP (Microsoft.Notes.exe / Microsoft.MicrosoftStickyNotes)
 * C11 reference decompilation for 1:1 Rust port.
 *
 * Covers:
 * - Multi-color sticky notes (Yellow, Green, Pink, Purple, Blue, Charcoal, Gray)
 * - Notes List with live case-insensitive search, color filter chips, pin badges,
 *   modified timestamps, open/closed status, and card actions
 * - Active Sticky Note editor with colored header bar, pin toggle, overflow color picker,
 *   rich text editing (bold, italic, underline, strikethrough, bulleted lists with
 *   auto-continuation), image placeholder attachment, and live word/character counter
 * - Settings page (Win11 Dark / Win11 Light / Win10 Fluent, confirm before deleting,
 *   enable insights, show formatting toolbar)
 * - Delete confirmation dialog with "Don't ask me again" toggle
 * - Exact Win32/UWP control IDs, responsive split/single layout geometry, hit-testing,
 *   and WndProc dispatch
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
#define UWP_WM_CHAR        0x0102u
#define UWP_WM_COMMAND     0x0111u
#define UWP_WM_TIMER       0x0113u
#define UWP_WM_LBUTTONDOWN 0x0201u

#define UWP_VK_BACK        0x08u
#define UWP_VK_RETURN      0x0Du
#define UWP_VK_ESCAPE      0x1Bu
#define UWP_VK_UP          0x26u
#define UWP_VK_DOWN        0x28u
#define UWP_VK_B           0x42u
#define UWP_VK_D           0x44u
#define UWP_VK_F           0x46u
#define UWP_VK_H           0x48u
#define UWP_VK_I           0x49u
#define UWP_VK_L           0x4Cu
#define UWP_VK_N           0x4Eu
#define UWP_VK_T           0x54u
#define UWP_VK_U           0x55u

#define UWP_KEY_MOD_CTRL   0x0001u
#define UWP_KEY_MOD_SHIFT  0x0002u

#define UWP_TIMER_ID_SYNC  1u

/* ------------------------------------------------------------------------- */
/* Dialog resource IDs (UWP XAML pages mapped to Win32 DLGTEMPLATE IDs)      */
/* ------------------------------------------------------------------------- */

#define IDD_NOTES_LIST           0x2601u
#define IDD_NOTE_EDITOR          0x2602u
#define IDD_NOTES_SETTINGS       0x2603u
#define IDD_NOTES_DELETE_CONFIRM 0x2604u

/* ------------------------------------------------------------------------- */
/* Notes List and Search control IDs                                         */
/* ------------------------------------------------------------------------- */

#define IDC_LIST_NEW_NOTE         6001u
#define IDC_LIST_SETTINGS         6002u
#define IDC_LIST_TITLE            6003u
#define IDC_SEARCH_EDIT           6004u
#define IDC_SEARCH_CLEAR          6005u
#define IDC_FILTER_ALL            6010u
#define IDC_FILTER_COLOR_BASE     6011u /* +0..6 (7 colors) */
#define IDC_NOTE_CARD_BASE        6100u /* +0..15 */
#define IDC_NOTE_CARD_DELETE_BASE 6120u /* +0..15 */
#define IDC_NOTE_CARD_PIN_BASE    6140u /* +0..15 */

/* ------------------------------------------------------------------------- */
/* Active Sticky Note editor and formatting toolbar control IDs              */
/* ------------------------------------------------------------------------- */

#define IDC_NOTE_NEW              6201u
#define IDC_NOTE_PIN              6202u
#define IDC_NOTE_MENU             6203u
#define IDC_NOTE_CLOSE            6204u
#define IDC_NOTE_LIST_TOGGLE      6205u
#define IDC_NOTE_EDITOR_BODY      6206u
#define IDC_NOTE_STATUS           6207u

#define IDC_COLOR_PICK_BASE       6220u /* +0..6 */
#define IDC_MENU_NOTES_LIST       6230u
#define IDC_MENU_DELETE_NOTE      6231u

#define IDC_FMT_BOLD              6240u
#define IDC_FMT_ITALIC            6241u
#define IDC_FMT_UNDERLINE         6242u
#define IDC_FMT_STRIKE            6243u
#define IDC_FMT_BULLET            6244u
#define IDC_FMT_ADD_IMAGE         6245u

#define IDC_NOTE_LINE_BASE        6260u /* +0..15 */

/* ------------------------------------------------------------------------- */
/* Settings page control IDs                                                 */
/* ------------------------------------------------------------------------- */

#define IDC_SET_BACK              6301u
#define IDC_SET_THEME_DARK        6302u
#define IDC_SET_THEME_LIGHT       6303u
#define IDC_SET_THEME_WIN10       6304u
#define IDC_SET_CONFIRM_DELETE    6305u
#define IDC_SET_ENABLE_INSIGHTS   6306u
#define IDC_SET_SHOW_TOOLBAR      6307u

/* ------------------------------------------------------------------------- */
/* Delete confirmation dialog control IDs                                    */
/* ------------------------------------------------------------------------- */

#define IDC_DEL_CONFIRM_YES       6401u
#define IDC_DEL_CONFIRM_NO        6402u
#define IDC_DEL_DONT_ASK          6403u

/* ------------------------------------------------------------------------- */
/* Capacities, formatting flags, and default geometry constants              */
/* ------------------------------------------------------------------------- */

#define UWP_STICKY_DEFAULT_W      860
#define UWP_STICKY_DEFAULT_H      580
#define UWP_STICKY_MIN_W          320
#define UWP_STICKY_MIN_H          320
#define UWP_STICKY_SPLIT_THRESH   680
#define UWP_STICKY_LIST_W         300
#define UWP_STICKY_HEADER_H       44
#define UWP_STICKY_TOOLBAR_H      40

#define UWP_MAX_NOTES             16u
#define UWP_MAX_NOTE_LINES        16u
#define UWP_MAX_LINE_LEN          96u
#define UWP_MAX_SEARCH_LEN        48u
#define UWP_MAX_HIT_REGIONS       96u

#define NOTE_FMT_NONE             0x00u
#define NOTE_FMT_BOLD             0x01u
#define NOTE_FMT_ITALIC           0x02u
#define NOTE_FMT_UNDERLINE        0x04u
#define NOTE_FMT_STRIKE           0x08u

#define NOTE_COLOR_COUNT          7u
#define NOTE_FILTER_NONE          (-1)

/* ------------------------------------------------------------------------- */
/* Enums and data structures                                                 */
/* ------------------------------------------------------------------------- */

typedef enum UwpNoteColor {
    NOTE_COLOR_YELLOW   = 0,
    NOTE_COLOR_GREEN    = 1,
    NOTE_COLOR_PINK     = 2,
    NOTE_COLOR_PURPLE   = 3,
    NOTE_COLOR_BLUE     = 4,
    NOTE_COLOR_CHARCOAL = 5,
    NOTE_COLOR_GRAY     = 6
} UwpNoteColor;

typedef struct UwpNotePalette {
    uint8_t header_rgba[4];
    uint8_t body_rgba[4];
    uint8_t border_rgba[4];
    uint8_t text_rgba[4];
    uint8_t muted_rgba[4];
} UwpNotePalette;

typedef enum UwpStickyView {
    STICKY_VIEW_SPLIT       = 0,
    STICKY_VIEW_NOTES_LIST  = 1,
    STICKY_VIEW_NOTE_EDITOR = 2,
    STICKY_VIEW_SETTINGS    = 3
} UwpStickyView;

typedef enum UwpStickyTheme {
    STICKY_THEME_WIN11_DARK  = 0,
    STICKY_THEME_WIN11_LIGHT = 1,
    STICKY_THEME_WIN10_LIGHT = 2
} UwpStickyTheme;

typedef struct UwpStickyRect {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} UwpStickyRect;

typedef struct UwpStickyHitRegion {
    uint32_t control_id;
    UwpStickyRect rect;
} UwpStickyHitRegion;

typedef struct UwpStickyLayout {
    int32_t width;
    int32_t height;
    bool split_active;
    UwpStickyRect list_pane;
    UwpStickyRect editor_pane;
    UwpStickyRect editor_header;
    UwpStickyRect editor_body;
    UwpStickyRect editor_toolbar;
    UwpStickyRect color_menu;
    UwpStickyRect delete_modal;
    UwpStickyHitRegion hits[UWP_MAX_HIT_REGIONS];
    uint32_t hit_count;
} UwpStickyLayout;

typedef struct UwpNoteLine {
    char text[UWP_MAX_LINE_LEN];
    uint8_t fmt;
    bool bulleted;
} UwpNoteLine;

typedef struct UwpStickyNote {
    uint32_t id;
    UwpNoteColor color;
    UwpNoteLine lines[UWP_MAX_NOTE_LINES];
    uint32_t line_count;
    uint32_t active_line;
    uint8_t active_fmt;
    bool open;
    bool pinned;
    bool has_image;
    char modified_label[16];
    uint32_t modified_seq;
} UwpStickyNote;

typedef struct UwpStickySettings {
    UwpStickyTheme theme;
    bool confirm_delete;
    bool enable_insights;
    bool show_toolbar;
} UwpStickySettings;

typedef struct UwpStickyApp {
    UwpStickyNote notes[UWP_MAX_NOTES];
    uint32_t note_count;
    uint32_t next_note_id;
    uint32_t active_note_id;
    UwpStickyView view;
    bool menu_open;
    bool delete_confirm_open;
    uint32_t delete_target_id;
    bool delete_dont_ask;
    bool search_focused;
    char search_query[UWP_MAX_SEARCH_LEN];
    int32_t filter_color; /* -1 = All, 0..6 = UwpNoteColor */
    int32_t width;
    int32_t height;
    uint32_t sync_ticks;
    bool closed;
    UwpStickySettings settings;
} UwpStickyApp;

/* ------------------------------------------------------------------------- */
/* String and palette helpers                                                */
/* ------------------------------------------------------------------------- */

static void uwp_copy_str(char *dst, size_t dst_cap, const char *src) {
    if (dst_cap == 0u) {
        return;
    }
    size_t i = 0u;
    while (src[i] != '\0' && i + 1u < dst_cap) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
}

static char uwp_ascii_lower(char c) {
    if (c >= 'A' && c <= 'Z') {
        return (char)(c + ('a' - 'A'));
    }
    return c;
}

static bool uwp_contains_ci(const char *haystack, const char *needle) {
    if (needle[0] == '\0') {
        return true;
    }
    size_t nlen = strlen(needle);
    size_t hlen = strlen(haystack);
    if (nlen > hlen) {
        return false;
    }
    for (size_t i = 0u; i + nlen <= hlen; i++) {
        bool match = true;
        for (size_t j = 0u; j < nlen; j++) {
            if (uwp_ascii_lower(haystack[i + j]) != uwp_ascii_lower(needle[j])) {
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

static const char *uwp_note_color_name(UwpNoteColor color) {
    switch (color) {
        case NOTE_COLOR_YELLOW:   return "Yellow";
        case NOTE_COLOR_GREEN:    return "Green";
        case NOTE_COLOR_PINK:     return "Pink";
        case NOTE_COLOR_PURPLE:   return "Purple";
        case NOTE_COLOR_BLUE:     return "Blue";
        case NOTE_COLOR_CHARCOAL: return "Charcoal";
        case NOTE_COLOR_GRAY:     return "Gray";
    }
    return "Yellow";
}

static UwpNotePalette uwp_note_color_palette(UwpNoteColor color) {
    switch (color) {
        case NOTE_COLOR_YELLOW: {
            UwpNotePalette p = {
                {0xFF, 0xF2, 0xAB, 0xFF},
                {0xFF, 0xF7, 0xD1, 0xFF},
                {0xE6, 0xD4, 0x7A, 0xFF},
                {0x1F, 0x1F, 0x1F, 0xFF},
                {0x66, 0x5E, 0x3D, 0xFF}
            };
            return p;
        }
        case NOTE_COLOR_GREEN: {
            UwpNotePalette p = {
                {0xCB, 0xF1, 0xC4, 0xFF},
                {0xE4, 0xF9, 0xE0, 0xFF},
                {0xA5, 0xD9, 0x9C, 0xFF},
                {0x1F, 0x1F, 0x1F, 0xFF},
                {0x44, 0x62, 0x41, 0xFF}
            };
            return p;
        }
        case NOTE_COLOR_PINK: {
            UwpNotePalette p = {
                {0xFF, 0xCC, 0xE5, 0xFF},
                {0xFF, 0xE4, 0xF1, 0xFF},
                {0xE6, 0xA8, 0xC7, 0xFF},
                {0x1F, 0x1F, 0x1F, 0xFF},
                {0x6E, 0x45, 0x59, 0xFF}
            };
            return p;
        }
        case NOTE_COLOR_PURPLE: {
            UwpNotePalette p = {
                {0xE7, 0xCF, 0xFF, 0xFF},
                {0xF2, 0xE6, 0xFF, 0xFF},
                {0xC8, 0xA8, 0xE6, 0xFF},
                {0x1F, 0x1F, 0x1F, 0xFF},
                {0x58, 0x47, 0x6B, 0xFF}
            };
            return p;
        }
        case NOTE_COLOR_BLUE: {
            UwpNotePalette p = {
                {0xCD, 0xE9, 0xFF, 0xFF},
                {0xE2, 0xF1, 0xFF, 0xFF},
                {0x9E, 0xC8, 0xE6, 0xFF},
                {0x1F, 0x1F, 0x1F, 0xFF},
                {0x3D, 0x5A, 0x73, 0xFF}
            };
            return p;
        }
        case NOTE_COLOR_CHARCOAL: {
            UwpNotePalette p = {
                {0x49, 0x47, 0x45, 0xFF},
                {0x33, 0x33, 0x33, 0xFF},
                {0x5A, 0x58, 0x56, 0xFF},
                {0xF5, 0xF5, 0xF5, 0xFF},
                {0xB8, 0xB6, 0xB4, 0xFF}
            };
            return p;
        }
        case NOTE_COLOR_GRAY: {
            UwpNotePalette p = {
                {0xE1, 0xDF, 0xDD, 0xFF},
                {0xF3, 0xF2, 0xF1, 0xFF},
                {0xC8, 0xC6, 0xC4, 0xFF},
                {0x1F, 0x1F, 0x1F, 0xFF},
                {0x5E, 0x5C, 0x5A, 0xFF}
            };
            return p;
        }
    }
    return uwp_note_color_palette(NOTE_COLOR_YELLOW);
}

/* ------------------------------------------------------------------------- */
/* Note helpers and initialization                                           */
/* ------------------------------------------------------------------------- */

static void uwp_note_add_line(UwpStickyNote *note, const char *text, uint8_t fmt, bool bulleted) {
    if (note->line_count >= UWP_MAX_NOTE_LINES) {
        return;
    }
    UwpNoteLine *line = &note->lines[note->line_count++];
    uwp_copy_str(line->text, sizeof(line->text), text);
    line->fmt = fmt;
    line->bulleted = bulleted;
}

static int32_t uwp_sticky_find_note_index(const UwpStickyApp *app, uint32_t note_id) {
    for (uint32_t i = 0u; i < app->note_count; i++) {
        if (app->notes[i].id == note_id) {
            return (int32_t)i;
        }
    }
    return -1;
}

static UwpStickyNote *uwp_sticky_active_note(UwpStickyApp *app) {
    int32_t idx = uwp_sticky_find_note_index(app, app->active_note_id);
    if (idx < 0) {
        return NULL;
    }
    return &app->notes[(uint32_t)idx];
}

static const UwpStickyNote *uwp_sticky_active_note_const(const UwpStickyApp *app) {
    int32_t idx = uwp_sticky_find_note_index(app, app->active_note_id);
    if (idx < 0) {
        return NULL;
    }
    return &app->notes[(uint32_t)idx];
}

static uint32_t uwp_sticky_note_word_count(const UwpStickyNote *note) {
    uint32_t words = 0u;
    for (uint32_t i = 0u; i < note->line_count; i++) {
        const char *s = note->lines[i].text;
        bool in_word = false;
        for (size_t j = 0u; s[j] != '\0'; j++) {
            bool is_space = (s[j] == ' ' || s[j] == '\t');
            if (!is_space && !in_word) {
                words++;
                in_word = true;
            } else if (is_space) {
                in_word = false;
            }
        }
    }
    return words;
}

static uint32_t uwp_sticky_note_char_count(const UwpStickyNote *note) {
    uint32_t chars = 0u;
    for (uint32_t i = 0u; i < note->line_count; i++) {
        chars += (uint32_t)strlen(note->lines[i].text);
    }
    return chars;
}

static bool uwp_sticky_note_matches_filter(const UwpStickyApp *app, const UwpStickyNote *note) {
    if (app->filter_color != NOTE_FILTER_NONE && (int32_t)note->color != app->filter_color) {
        return false;
    }
    if (app->search_query[0] == '\0') {
        return true;
    }
    if (uwp_contains_ci(uwp_note_color_name(note->color), app->search_query)) {
        return true;
    }
    for (uint32_t i = 0u; i < note->line_count; i++) {
        if (uwp_contains_ci(note->lines[i].text, app->search_query)) {
            return true;
        }
    }
    return false;
}

static uint32_t uwp_sticky_visible_notes(
    const UwpStickyApp *app,
    uint32_t *out_indices,
    uint32_t max_out
) {
    uint32_t count = 0u;
    /* Pinned notes appear first, followed by unpinned notes. */
    for (int pass = 0; pass < 2; pass++) {
        bool want_pinned = (pass == 0);
        for (uint32_t i = 0u; i < app->note_count && count < max_out; i++) {
            if (app->notes[i].pinned == want_pinned &&
                uwp_sticky_note_matches_filter(app, &app->notes[i])) {
                out_indices[count++] = i;
            }
        }
    }
    return count;
}

static void uwp_sticky_init(UwpStickyApp *app) {
    memset(app, 0, sizeof(*app));
    app->width = UWP_STICKY_DEFAULT_W;
    app->height = UWP_STICKY_DEFAULT_H;
    app->view = STICKY_VIEW_SPLIT;
    app->filter_color = NOTE_FILTER_NONE;
    app->next_note_id = 1u;

    app->settings.theme = STICKY_THEME_WIN11_DARK;
    app->settings.confirm_delete = true;
    app->settings.enable_insights = true;
    app->settings.show_toolbar = true;

    /* Note 1: Yellow (open, pinned) */
    {
        UwpStickyNote *n = &app->notes[app->note_count++];
        n->id = app->next_note_id++;
        n->color = NOTE_COLOR_YELLOW;
        n->open = true;
        n->pinned = true;
        uwp_copy_str(n->modified_label, sizeof(n->modified_label), "10:42 AM");
        n->modified_seq = 6u;
        uwp_note_add_line(n, "Groceries & Errands", NOTE_FMT_BOLD, false);
        uwp_note_add_line(n, "Oat milk and espresso beans", NOTE_FMT_NONE, true);
        uwp_note_add_line(n, "Pick up dry cleaning", NOTE_FMT_NONE, true);
        uwp_note_add_line(n, "Call dentist at 3:00 PM", NOTE_FMT_NONE, true);
        n->active_line = 0u;
        n->active_fmt = NOTE_FMT_BOLD;
    }

    /* Note 2: Blue (open) */
    {
        UwpStickyNote *n = &app->notes[app->note_count++];
        n->id = app->next_note_id++;
        n->color = NOTE_COLOR_BLUE;
        n->open = true;
        n->pinned = false;
        uwp_copy_str(n->modified_label, sizeof(n->modified_label), "9:15 AM");
        n->modified_seq = 5u;
        uwp_note_add_line(n, "Release Checklist", NOTE_FMT_BOLD, false);
        uwp_note_add_line(n, "Run unit tests and check layout", NOTE_FMT_NONE, true);
        uwp_note_add_line(n, "Verify C11 zero-warning build", NOTE_FMT_NONE, true);
        uwp_note_add_line(n, "Inspect RGBA32 screenshots", NOTE_FMT_NONE, true);
        n->active_line = 0u;
        n->active_fmt = NOTE_FMT_BOLD;
    }

    /* Note 3: Pink (open) */
    {
        UwpStickyNote *n = &app->notes[app->note_count++];
        n->id = app->next_note_id++;
        n->color = NOTE_COLOR_PINK;
        n->open = true;
        n->pinned = false;
        uwp_copy_str(n->modified_label, sizeof(n->modified_label), "Yesterday");
        n->modified_seq = 4u;
        uwp_note_add_line(n, "Reading List", NOTE_FMT_ITALIC, false);
        uwp_note_add_line(n, "Designing Data-Intensive Applications", NOTE_FMT_NONE, false);
        uwp_note_add_line(n, "The Art of Doing Science and Engineering", NOTE_FMT_NONE, false);
        n->active_line = 0u;
        n->active_fmt = NOTE_FMT_ITALIC;
    }

    /* Note 4: Green (closed) */
    {
        UwpStickyNote *n = &app->notes[app->note_count++];
        n->id = app->next_note_id++;
        n->color = NOTE_COLOR_GREEN;
        n->open = false;
        n->pinned = false;
        uwp_copy_str(n->modified_label, sizeof(n->modified_label), "Mon");
        n->modified_seq = 3u;
        uwp_note_add_line(n, "Weekend Hike", NOTE_FMT_BOLD, false);
        uwp_note_add_line(n, "Trailhead opens at 7:30 AM", NOTE_FMT_NONE, false);
        uwp_note_add_line(n, "Bring water, map, and rain shell", NOTE_FMT_NONE, true);
        n->active_line = 0u;
        n->active_fmt = NOTE_FMT_BOLD;
    }

    /* Note 5: Purple (closed) */
    {
        UwpStickyNote *n = &app->notes[app->note_count++];
        n->id = app->next_note_id++;
        n->color = NOTE_COLOR_PURPLE;
        n->open = false;
        n->pinned = false;
        uwp_copy_str(n->modified_label, sizeof(n->modified_label), "Sun");
        n->modified_seq = 2u;
        uwp_note_add_line(n, "Shortcuts", NOTE_FMT_UNDERLINE, false);
        uwp_note_add_line(n, "Ctrl+N new note, Ctrl+B bold", NOTE_FMT_NONE, false);
        uwp_note_add_line(n, "Ctrl+I italic, Ctrl+Shift+L list", NOTE_FMT_NONE, false);
        n->active_line = 0u;
        n->active_fmt = NOTE_FMT_UNDERLINE;
    }

    /* Note 6: Charcoal (closed) */
    {
        UwpStickyNote *n = &app->notes[app->note_count++];
        n->id = app->next_note_id++;
        n->color = NOTE_COLOR_CHARCOAL;
        n->open = false;
        n->pinned = false;
        uwp_copy_str(n->modified_label, sizeof(n->modified_label), "Sat");
        n->modified_seq = 1u;
        uwp_note_add_line(n, "Dark Mode Notes", NOTE_FMT_BOLD, false);
        uwp_note_add_line(n, "High contrast charcoal surface", NOTE_FMT_NONE, false);
        uwp_note_add_line(n, "Subtle 1px Fluent borders", NOTE_FMT_NONE, false);
        n->active_line = 0u;
        n->active_fmt = NOTE_FMT_BOLD;
    }

    app->active_note_id = app->notes[0].id;
}

/* ------------------------------------------------------------------------- */
/* Note CRUD and rich text editing                                           */
/* ------------------------------------------------------------------------- */

static uint32_t uwp_sticky_create_note(UwpStickyApp *app, UwpNoteColor color) {
    if (app->note_count >= UWP_MAX_NOTES) {
        return 0u;
    }
    UwpStickyNote *n = &app->notes[app->note_count++];
    memset(n, 0, sizeof(*n));
    n->id = app->next_note_id++;
    n->color = color;
    n->open = true;
    n->pinned = false;
    n->line_count = 1u;
    n->active_line = 0u;
    n->active_fmt = NOTE_FMT_NONE;
    uwp_copy_str(n->modified_label, sizeof(n->modified_label), "Just now");
    n->modified_seq = app->sync_ticks + 10u;

    app->active_note_id = n->id;
    app->menu_open = false;
    app->search_focused = false;
    if (app->view == STICKY_VIEW_NOTES_LIST || app->view == STICKY_VIEW_SETTINGS) {
        app->view = (app->width >= UWP_STICKY_SPLIT_THRESH)
                        ? STICKY_VIEW_SPLIT
                        : STICKY_VIEW_NOTE_EDITOR;
    }
    return n->id;
}

static bool uwp_sticky_delete_note_now(UwpStickyApp *app, uint32_t note_id) {
    int32_t idx = uwp_sticky_find_note_index(app, note_id);
    if (idx < 0) {
        return false;
    }
    uint32_t u = (uint32_t)idx;
    for (uint32_t i = u; i + 1u < app->note_count; i++) {
        app->notes[i] = app->notes[i + 1u];
    }
    app->note_count--;
    app->menu_open = false;
    app->delete_confirm_open = false;
    app->delete_target_id = 0u;

    if (app->active_note_id == note_id) {
        if (app->note_count > 0u) {
            uint32_t next_idx = (u < app->note_count) ? u : (app->note_count - 1u);
            app->active_note_id = app->notes[next_idx].id;
        } else {
            app->active_note_id = 0u;
        }
    }
    return true;
}

static bool uwp_sticky_request_delete(UwpStickyApp *app, uint32_t note_id) {
    if (uwp_sticky_find_note_index(app, note_id) < 0) {
        return false;
    }
    app->menu_open = false;
    if (app->settings.confirm_delete) {
        app->delete_confirm_open = true;
        app->delete_target_id = note_id;
        app->delete_dont_ask = false;
        return true;
    }
    return uwp_sticky_delete_note_now(app, note_id);
}

static bool uwp_sticky_insert_char(UwpStickyApp *app, char ch) {
    if (ch < 0x20 || ch > 0x7E) {
        return false;
    }
    if (app->search_focused) {
        size_t len = strlen(app->search_query);
        if (len + 1u < sizeof(app->search_query)) {
            app->search_query[len] = ch;
            app->search_query[len + 1u] = '\0';
            return true;
        }
        return false;
    }
    UwpStickyNote *n = uwp_sticky_active_note(app);
    if (n == NULL) {
        return false;
    }
    if (n->line_count == 0u) {
        n->line_count = 1u;
        n->active_line = 0u;
    }
    UwpNoteLine *line = &n->lines[n->active_line];
    size_t len = strlen(line->text);
    if (len + 1u >= UWP_MAX_LINE_LEN) {
        return false;
    }
    line->text[len] = ch;
    line->text[len + 1u] = '\0';
    line->fmt = n->active_fmt;
    uwp_copy_str(n->modified_label, sizeof(n->modified_label), "Just now");
    return true;
}

static bool uwp_sticky_backspace(UwpStickyApp *app) {
    if (app->search_focused) {
        size_t len = strlen(app->search_query);
        if (len > 0u) {
            app->search_query[len - 1u] = '\0';
            return true;
        }
        return false;
    }
    UwpStickyNote *n = uwp_sticky_active_note(app);
    if (n == NULL || n->line_count == 0u) {
        return false;
    }
    UwpNoteLine *line = &n->lines[n->active_line];
    size_t len = strlen(line->text);
    if (len > 0u) {
        line->text[len - 1u] = '\0';
        uwp_copy_str(n->modified_label, sizeof(n->modified_label), "Just now");
        return true;
    }
    if (line->bulleted) {
        line->bulleted = false;
        return true;
    }
    if (n->active_line > 0u) {
        uint32_t cur = n->active_line;
        for (uint32_t i = cur; i + 1u < n->line_count; i++) {
            n->lines[i] = n->lines[i + 1u];
        }
        n->line_count--;
        n->active_line = cur - 1u;
        n->active_fmt = n->lines[n->active_line].fmt;
        uwp_copy_str(n->modified_label, sizeof(n->modified_label), "Just now");
        return true;
    }
    return false;
}

static bool uwp_sticky_insert_newline(UwpStickyApp *app) {
    if (app->search_focused) {
        app->search_focused = false;
        return true;
    }
    UwpStickyNote *n = uwp_sticky_active_note(app);
    if (n == NULL) {
        return false;
    }
    if (n->line_count == 0u) {
        n->line_count = 1u;
        n->active_line = 0u;
    }
    UwpNoteLine *cur = &n->lines[n->active_line];
    /* Pressing Enter on an empty bulleted line exits bullet list mode. */
    if (cur->bulleted && cur->text[0] == '\0') {
        cur->bulleted = false;
        return true;
    }
    if (n->line_count >= UWP_MAX_NOTE_LINES) {
        return false;
    }
    bool inherit_bullet = cur->bulleted;
    uint32_t insert_at = n->active_line + 1u;
    for (uint32_t i = n->line_count; i > insert_at; i--) {
        n->lines[i] = n->lines[i - 1u];
    }
    memset(&n->lines[insert_at], 0, sizeof(UwpNoteLine));
    n->lines[insert_at].fmt = n->active_fmt;
    n->lines[insert_at].bulleted = inherit_bullet;
    n->line_count++;
    n->active_line = insert_at;
    uwp_copy_str(n->modified_label, sizeof(n->modified_label), "Just now");
    return true;
}

static bool uwp_sticky_toggle_format(UwpStickyApp *app, uint8_t fmt_flag) {
    UwpStickyNote *n = uwp_sticky_active_note(app);
    if (n == NULL) {
        return false;
    }
    n->active_fmt ^= fmt_flag;
    if (n->active_line < n->line_count) {
        n->lines[n->active_line].fmt = n->active_fmt;
    }
    return true;
}

static bool uwp_sticky_toggle_bullet(UwpStickyApp *app) {
    UwpStickyNote *n = uwp_sticky_active_note(app);
    if (n == NULL || n->line_count == 0u) {
        return false;
    }
    n->lines[n->active_line].bulleted = !n->lines[n->active_line].bulleted;
    return true;
}

/* ------------------------------------------------------------------------- */
/* Layout geometry and hit-testing                                           */
/* ------------------------------------------------------------------------- */

static UwpStickyRect uwp_rect(int32_t x, int32_t y, int32_t w, int32_t h) {
    UwpStickyRect r;
    r.x = x;
    r.y = y;
    r.w = w;
    r.h = h;
    return r;
}

static bool uwp_rect_contains(UwpStickyRect r, int32_t x, int32_t y) {
    return x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
}

static void uwp_layout_push_hit(UwpStickyLayout *layout, uint32_t control_id, UwpStickyRect r) {
    if (layout->hit_count < UWP_MAX_HIT_REGIONS) {
        layout->hits[layout->hit_count].control_id = control_id;
        layout->hits[layout->hit_count].rect = r;
        layout->hit_count++;
    }
}

static void uwp_sticky_compute_layout(const UwpStickyApp *app, UwpStickyLayout *out) {
    memset(out, 0, sizeof(*out));
    int32_t w = (app->width < UWP_STICKY_MIN_W) ? UWP_STICKY_MIN_W : app->width;
    int32_t h = (app->height < UWP_STICKY_MIN_H) ? UWP_STICKY_MIN_H : app->height;
    out->width = w;
    out->height = h;

    /* Delete confirmation modal takes full precedence for hit-testing. */
    if (app->delete_confirm_open) {
        int32_t mw = 320;
        int32_t mh = 168;
        int32_t mx = (w - mw) / 2;
        int32_t my = (h - mh) / 2;
        out->delete_modal = uwp_rect(mx, my, mw, mh);
        uwp_layout_push_hit(out, IDC_DEL_DONT_ASK, uwp_rect(mx + 20, my + 74, 180, 24));
        uwp_layout_push_hit(out, IDC_DEL_CONFIRM_YES, uwp_rect(mx + 20, my + 114, 130, 34));
        uwp_layout_push_hit(out, IDC_DEL_CONFIRM_NO, uwp_rect(mx + 168, my + 114, 132, 34));
        return;
    }

    if (app->view == STICKY_VIEW_SETTINGS) {
        out->list_pane = uwp_rect(0, 0, w, h);
        uwp_layout_push_hit(out, IDC_SET_BACK, uwp_rect(16, 12, 84, 30));
        uwp_layout_push_hit(out, IDC_SET_THEME_DARK, uwp_rect(24, 112, 110, 32));
        uwp_layout_push_hit(out, IDC_SET_THEME_LIGHT, uwp_rect(144, 112, 110, 32));
        uwp_layout_push_hit(out, IDC_SET_THEME_WIN10, uwp_rect(264, 112, 118, 32));
        uwp_layout_push_hit(out, IDC_SET_CONFIRM_DELETE, uwp_rect(24, 174, 260, 32));
        uwp_layout_push_hit(out, IDC_SET_ENABLE_INSIGHTS, uwp_rect(24, 218, 260, 32));
        uwp_layout_push_hit(out, IDC_SET_SHOW_TOOLBAR, uwp_rect(24, 262, 260, 32));
        return;
    }

    bool split = (app->view == STICKY_VIEW_SPLIT && w >= UWP_STICKY_SPLIT_THRESH);
    out->split_active = split;

    bool show_list = split || (app->view == STICKY_VIEW_NOTES_LIST);
    bool show_editor = split || (app->view == STICKY_VIEW_NOTE_EDITOR) ||
                       (app->view == STICKY_VIEW_SPLIT && !split);

    if (show_list) {
        int32_t lw = split ? UWP_STICKY_LIST_W : w;
        out->list_pane = uwp_rect(0, 0, lw, h);

        /* Header bar: + New Note, Settings */
        uwp_layout_push_hit(out, IDC_LIST_NEW_NOTE, uwp_rect(8, 8, 32, 28));
        uwp_layout_push_hit(out, IDC_LIST_SETTINGS, uwp_rect(lw - 40, 8, 32, 28));

        /* Search box & clear button */
        uwp_layout_push_hit(out, IDC_SEARCH_EDIT, uwp_rect(12, 50, lw - 54, 30));
        uwp_layout_push_hit(out, IDC_SEARCH_CLEAR, uwp_rect(lw - 38, 50, 26, 30));

        /* Color filter chips */
        int32_t fx = 12;
        uwp_layout_push_hit(out, IDC_FILTER_ALL, uwp_rect(fx, 88, 32, 22));
        fx += 38;
        for (uint32_t c = 0u; c < NOTE_COLOR_COUNT; c++) {
            uwp_layout_push_hit(out, IDC_FILTER_COLOR_BASE + c, uwp_rect(fx, 88, 22, 22));
            fx += 28;
        }

        /* Visible note cards */
        uint32_t visible[UWP_MAX_NOTES];
        uint32_t vis_count = uwp_sticky_visible_notes(app, visible, UWP_MAX_NOTES);
        int32_t card_y = 120;
        for (uint32_t i = 0u; i < vis_count; i++) {
            if (card_y + 76 > h - 8) {
                break;
            }
            int32_t card_w = lw - 24;
            /* Card action buttons pushed first or checked in reverse order */
            uwp_layout_push_hit(out, IDC_NOTE_CARD_BASE + i, uwp_rect(12, card_y, card_w, 72));
            uwp_layout_push_hit(
                out,
                IDC_NOTE_CARD_PIN_BASE + i,
                uwp_rect(12 + card_w - 56, card_y + 8, 22, 22)
            );
            uwp_layout_push_hit(
                out,
                IDC_NOTE_CARD_DELETE_BASE + i,
                uwp_rect(12 + card_w - 28, card_y + 8, 22, 22)
            );
            card_y += 80;
        }
    }

    if (show_editor) {
        int32_t ex = split ? UWP_STICKY_LIST_W : 0;
        int32_t ew = w - ex;
        int32_t tb_h = app->settings.show_toolbar ? UWP_STICKY_TOOLBAR_H : 0;
        out->editor_pane = uwp_rect(ex, 0, ew, h);
        out->editor_header = uwp_rect(ex, 0, ew, UWP_STICKY_HEADER_H);
        out->editor_body = uwp_rect(
            ex,
            UWP_STICKY_HEADER_H,
            ew,
            h - UWP_STICKY_HEADER_H - tb_h
        );
        out->editor_toolbar = uwp_rect(ex, h - tb_h, ew, tb_h);

        /* Top bar buttons: +, List toggle, Pin, ..., X */
        uwp_layout_push_hit(out, IDC_NOTE_NEW, uwp_rect(ex + 8, 8, 30, 28));
        uwp_layout_push_hit(out, IDC_NOTE_LIST_TOGGLE, uwp_rect(ex + 44, 8, 30, 28));
        uwp_layout_push_hit(out, IDC_NOTE_PIN, uwp_rect(ex + ew - 108, 8, 30, 28));
        uwp_layout_push_hit(out, IDC_NOTE_MENU, uwp_rect(ex + ew - 72, 8, 30, 28));
        uwp_layout_push_hit(out, IDC_NOTE_CLOSE, uwp_rect(ex + ew - 36, 8, 30, 28));

        /* Editor lines */
        const UwpStickyNote *n = uwp_sticky_active_note_const(app);
        if (n != NULL) {
            int32_t ly = out->editor_body.y + 14;
            for (uint32_t i = 0u; i < n->line_count; i++) {
                if (ly + 24 > out->editor_body.y + out->editor_body.h) {
                    break;
                }
                uwp_layout_push_hit(
                    out,
                    IDC_NOTE_LINE_BASE + i,
                    uwp_rect(ex + 14, ly, ew - 28, 24)
                );
                ly += 26;
            }
        }
        uwp_layout_push_hit(out, IDC_NOTE_EDITOR_BODY, out->editor_body);

        /* Bottom formatting toolbar */
        if (app->settings.show_toolbar) {
            int32_t ty = out->editor_toolbar.y + 6;
            uwp_layout_push_hit(out, IDC_FMT_BOLD, uwp_rect(ex + 10, ty, 30, 28));
            uwp_layout_push_hit(out, IDC_FMT_ITALIC, uwp_rect(ex + 44, ty, 30, 28));
            uwp_layout_push_hit(out, IDC_FMT_UNDERLINE, uwp_rect(ex + 78, ty, 30, 28));
            uwp_layout_push_hit(out, IDC_FMT_STRIKE, uwp_rect(ex + 112, ty, 34, 28));
            uwp_layout_push_hit(out, IDC_FMT_BULLET, uwp_rect(ex + 150, ty, 34, 28));
            uwp_layout_push_hit(out, IDC_FMT_ADD_IMAGE, uwp_rect(ex + 188, ty, 34, 28));
        }

        /* Overflow color picker menu (drawn on top of editor body) */
        if (app->menu_open) {
            int32_t mw = (ew < 280) ? (ew - 16) : 280;
            int32_t mh = 112;
            int32_t mx = ex + ew - mw - 8;
            int32_t my = UWP_STICKY_HEADER_H;
            out->color_menu = uwp_rect(mx, my, mw, mh);

            int32_t sw = mw / (int32_t)NOTE_COLOR_COUNT;
            for (uint32_t c = 0u; c < NOTE_COLOR_COUNT; c++) {
                uwp_layout_push_hit(
                    out,
                    IDC_COLOR_PICK_BASE + c,
                    uwp_rect(mx + (int32_t)c * sw, my, sw, 40)
                );
            }
            uwp_layout_push_hit(out, IDC_MENU_NOTES_LIST, uwp_rect(mx + 8, my + 46, mw - 16, 28));
            uwp_layout_push_hit(out, IDC_MENU_DELETE_NOTE, uwp_rect(mx + 8, my + 78, mw - 16, 28));
        }
    }
}

static uint32_t uwp_sticky_hit_test(const UwpStickyLayout *layout, int32_t x, int32_t y) {
    /* Reverse scan so top-most controls (overlays, card action buttons) win. */
    for (uint32_t i = layout->hit_count; i > 0u; i--) {
        if (uwp_rect_contains(layout->hits[i - 1u].rect, x, y)) {
            return layout->hits[i - 1u].control_id;
        }
    }
    return 0u;
}

/* ------------------------------------------------------------------------- */
/* Command dispatch and WndProc                                              */
/* ------------------------------------------------------------------------- */

static bool uwp_sticky_dispatch_command(UwpStickyApp *app, uint32_t cmd_id) {
    /* Delete confirmation modal commands */
    if (cmd_id == IDC_DEL_DONT_ASK) {
        app->delete_dont_ask = !app->delete_dont_ask;
        return true;
    }
    if (cmd_id == IDC_DEL_CONFIRM_YES) {
        if (app->delete_dont_ask) {
            app->settings.confirm_delete = false;
        }
        return uwp_sticky_delete_note_now(app, app->delete_target_id);
    }
    if (cmd_id == IDC_DEL_CONFIRM_NO) {
        app->delete_confirm_open = false;
        app->delete_target_id = 0u;
        return true;
    }

    /* Notes list header and search */
    if (cmd_id == IDC_LIST_NEW_NOTE || cmd_id == IDC_NOTE_NEW) {
        UwpNoteColor next_color = (UwpNoteColor)(app->next_note_id % NOTE_COLOR_COUNT);
        return uwp_sticky_create_note(app, next_color) != 0u;
    }
    if (cmd_id == IDC_LIST_SETTINGS) {
        app->view = STICKY_VIEW_SETTINGS;
        app->menu_open = false;
        app->search_focused = false;
        return true;
    }
    if (cmd_id == IDC_SEARCH_EDIT) {
        app->search_focused = true;
        return true;
    }
    if (cmd_id == IDC_SEARCH_CLEAR) {
        app->search_query[0] = '\0';
        app->filter_color = NOTE_FILTER_NONE;
        app->search_focused = false;
        return true;
    }
    if (cmd_id == IDC_FILTER_ALL) {
        app->filter_color = NOTE_FILTER_NONE;
        return true;
    }
    if (cmd_id >= IDC_FILTER_COLOR_BASE && cmd_id < IDC_FILTER_COLOR_BASE + NOTE_COLOR_COUNT) {
        int32_t col = (int32_t)(cmd_id - IDC_FILTER_COLOR_BASE);
        app->filter_color = (app->filter_color == col) ? NOTE_FILTER_NONE : col;
        return true;
    }

    /* Note list cards (indexed into visible filtered list) */
    if (cmd_id >= IDC_NOTE_CARD_BASE && cmd_id < IDC_NOTE_CARD_BASE + UWP_MAX_NOTES) {
        uint32_t vis[UWP_MAX_NOTES];
        uint32_t vis_count = uwp_sticky_visible_notes(app, vis, UWP_MAX_NOTES);
        uint32_t slot = cmd_id - IDC_NOTE_CARD_BASE;
        if (slot < vis_count) {
            UwpStickyNote *n = &app->notes[vis[slot]];
            n->open = true;
            app->active_note_id = n->id;
            app->menu_open = false;
            app->search_focused = false;
            if (app->view == STICKY_VIEW_NOTES_LIST) {
                app->view = (app->width >= UWP_STICKY_SPLIT_THRESH)
                                ? STICKY_VIEW_SPLIT
                                : STICKY_VIEW_NOTE_EDITOR;
            }
            return true;
        }
        return false;
    }
    if (cmd_id >= IDC_NOTE_CARD_PIN_BASE && cmd_id < IDC_NOTE_CARD_PIN_BASE + UWP_MAX_NOTES) {
        uint32_t vis[UWP_MAX_NOTES];
        uint32_t vis_count = uwp_sticky_visible_notes(app, vis, UWP_MAX_NOTES);
        uint32_t slot = cmd_id - IDC_NOTE_CARD_PIN_BASE;
        if (slot < vis_count) {
            app->notes[vis[slot]].pinned = !app->notes[vis[slot]].pinned;
            return true;
        }
        return false;
    }
    if (cmd_id >= IDC_NOTE_CARD_DELETE_BASE && cmd_id < IDC_NOTE_CARD_DELETE_BASE + UWP_MAX_NOTES) {
        uint32_t vis[UWP_MAX_NOTES];
        uint32_t vis_count = uwp_sticky_visible_notes(app, vis, UWP_MAX_NOTES);
        uint32_t slot = cmd_id - IDC_NOTE_CARD_DELETE_BASE;
        if (slot < vis_count) {
            return uwp_sticky_request_delete(app, app->notes[vis[slot]].id);
        }
        return false;
    }

    /* Active note header and menu */
    if (cmd_id == IDC_NOTE_PIN) {
        UwpStickyNote *n = uwp_sticky_active_note(app);
        if (n == NULL) {
            return false;
        }
        n->pinned = !n->pinned;
        return true;
    }
    if (cmd_id == IDC_NOTE_MENU) {
        app->menu_open = !app->menu_open;
        return true;
    }
    if (cmd_id == IDC_NOTE_CLOSE) {
        UwpStickyNote *n = uwp_sticky_active_note(app);
        if (n != NULL) {
            n->open = false;
        }
        app->menu_open = false;
        if (app->view == STICKY_VIEW_NOTE_EDITOR) {
            app->view = STICKY_VIEW_NOTES_LIST;
        }
        return true;
    }
    if (cmd_id == IDC_NOTE_LIST_TOGGLE || cmd_id == IDC_MENU_NOTES_LIST) {
        app->menu_open = false;
        if (app->width >= UWP_STICKY_SPLIT_THRESH) {
            app->view = (app->view == STICKY_VIEW_SPLIT)
                            ? STICKY_VIEW_NOTE_EDITOR
                            : STICKY_VIEW_SPLIT;
        } else {
            app->view = (app->view == STICKY_VIEW_NOTES_LIST)
                            ? STICKY_VIEW_NOTE_EDITOR
                            : STICKY_VIEW_NOTES_LIST;
        }
        return true;
    }
    if (cmd_id == IDC_MENU_DELETE_NOTE) {
        return uwp_sticky_request_delete(app, app->active_note_id);
    }
    if (cmd_id >= IDC_COLOR_PICK_BASE && cmd_id < IDC_COLOR_PICK_BASE + NOTE_COLOR_COUNT) {
        UwpStickyNote *n = uwp_sticky_active_note(app);
        if (n == NULL) {
            return false;
        }
        n->color = (UwpNoteColor)(cmd_id - IDC_COLOR_PICK_BASE);
        app->menu_open = false;
        return true;
    }

    /* Formatting toolbar */
    if (cmd_id == IDC_FMT_BOLD) {
        return uwp_sticky_toggle_format(app, NOTE_FMT_BOLD);
    }
    if (cmd_id == IDC_FMT_ITALIC) {
        return uwp_sticky_toggle_format(app, NOTE_FMT_ITALIC);
    }
    if (cmd_id == IDC_FMT_UNDERLINE) {
        return uwp_sticky_toggle_format(app, NOTE_FMT_UNDERLINE);
    }
    if (cmd_id == IDC_FMT_STRIKE) {
        return uwp_sticky_toggle_format(app, NOTE_FMT_STRIKE);
    }
    if (cmd_id == IDC_FMT_BULLET) {
        return uwp_sticky_toggle_bullet(app);
    }
    if (cmd_id == IDC_FMT_ADD_IMAGE) {
        UwpStickyNote *n = uwp_sticky_active_note(app);
        if (n == NULL) {
            return false;
        }
        n->has_image = !n->has_image;
        return true;
    }
    if (cmd_id == IDC_NOTE_EDITOR_BODY) {
        app->search_focused = false;
        app->menu_open = false;
        return true;
    }
    if (cmd_id >= IDC_NOTE_LINE_BASE && cmd_id < IDC_NOTE_LINE_BASE + UWP_MAX_NOTE_LINES) {
        UwpStickyNote *n = uwp_sticky_active_note(app);
        uint32_t line_idx = cmd_id - IDC_NOTE_LINE_BASE;
        if (n != NULL && line_idx < n->line_count) {
            n->active_line = line_idx;
            n->active_fmt = n->lines[line_idx].fmt;
            app->search_focused = false;
            app->menu_open = false;
            return true;
        }
        return false;
    }

    /* Settings page */
    if (cmd_id == IDC_SET_BACK) {
        app->view = (app->width >= UWP_STICKY_SPLIT_THRESH)
                        ? STICKY_VIEW_SPLIT
                        : STICKY_VIEW_NOTES_LIST;
        return true;
    }
    if (cmd_id == IDC_SET_THEME_DARK) {
        app->settings.theme = STICKY_THEME_WIN11_DARK;
        return true;
    }
    if (cmd_id == IDC_SET_THEME_LIGHT) {
        app->settings.theme = STICKY_THEME_WIN11_LIGHT;
        return true;
    }
    if (cmd_id == IDC_SET_THEME_WIN10) {
        app->settings.theme = STICKY_THEME_WIN10_LIGHT;
        return true;
    }
    if (cmd_id == IDC_SET_CONFIRM_DELETE) {
        app->settings.confirm_delete = !app->settings.confirm_delete;
        return true;
    }
    if (cmd_id == IDC_SET_ENABLE_INSIGHTS) {
        app->settings.enable_insights = !app->settings.enable_insights;
        return true;
    }
    if (cmd_id == IDC_SET_SHOW_TOOLBAR) {
        app->settings.show_toolbar = !app->settings.show_toolbar;
        return true;
    }

    return false;
}

static int64_t uwp_sticky_wndproc(
    UwpStickyApp *app,
    uint32_t msg,
    uint64_t wparam,
    int64_t lparam
) {
    switch (msg) {
        case UWP_WM_CREATE:
            uwp_sticky_init(app);
            return 0;

        case UWP_WM_SIZE: {
            int32_t nw = (int32_t)(lparam & 0xFFFF);
            int32_t nh = (int32_t)((lparam >> 16) & 0xFFFF);
            app->width = (nw < UWP_STICKY_MIN_W) ? UWP_STICKY_MIN_W : nw;
            app->height = (nh < UWP_STICKY_MIN_H) ? UWP_STICKY_MIN_H : nh;
            return 0;
        }

        case UWP_WM_CLOSE:
            app->closed = true;
            return 0;

        case UWP_WM_COMMAND: {
            uint32_t cmd_id = (uint32_t)(wparam & 0xFFFFu);
            return uwp_sticky_dispatch_command(app, cmd_id) ? 0 : 1;
        }

        case UWP_WM_TIMER:
            if ((uint32_t)wparam == UWP_TIMER_ID_SYNC) {
                app->sync_ticks++;
                return 0;
            }
            return 1;

        case UWP_WM_LBUTTONDOWN: {
            int32_t x = (int32_t)(int16_t)(lparam & 0xFFFF);
            int32_t y = (int32_t)(int16_t)((lparam >> 16) & 0xFFFF);
            UwpStickyLayout layout;
            uwp_sticky_compute_layout(app, &layout);
            uint32_t hit = uwp_sticky_hit_test(&layout, x, y);
            if (hit != 0u) {
                uwp_sticky_dispatch_command(app, hit);
                return 0;
            }
            app->menu_open = false;
            return 1;
        }

        case UWP_WM_CHAR: {
            char ch = (char)(wparam & 0x7Fu);
            return uwp_sticky_insert_char(app, ch) ? 0 : 1;
        }

        case UWP_WM_KEYDOWN: {
            uint32_t vk = (uint32_t)(wparam & 0xFFFFu);
            uint32_t mods = (uint32_t)(lparam & 0xFFFF);
            bool ctrl = (mods & UWP_KEY_MOD_CTRL) != 0u;
            bool shift = (mods & UWP_KEY_MOD_SHIFT) != 0u;

            if (vk == UWP_VK_ESCAPE) {
                if (app->delete_confirm_open) {
                    app->delete_confirm_open = false;
                    app->delete_target_id = 0u;
                    return 0;
                }
                if (app->menu_open) {
                    app->menu_open = false;
                    return 0;
                }
                if (app->search_focused) {
                    app->search_query[0] = '\0';
                    app->search_focused = false;
                    return 0;
                }
                return 0;
            }
            if (vk == UWP_VK_BACK) {
                return uwp_sticky_backspace(app) ? 0 : 1;
            }
            if (vk == UWP_VK_RETURN) {
                return uwp_sticky_insert_newline(app) ? 0 : 1;
            }
            if (vk == UWP_VK_UP) {
                UwpStickyNote *n = uwp_sticky_active_note(app);
                if (n != NULL && n->active_line > 0u) {
                    n->active_line--;
                    n->active_fmt = n->lines[n->active_line].fmt;
                    return 0;
                }
                return 1;
            }
            if (vk == UWP_VK_DOWN) {
                UwpStickyNote *n = uwp_sticky_active_note(app);
                if (n != NULL && n->active_line + 1u < n->line_count) {
                    n->active_line++;
                    n->active_fmt = n->lines[n->active_line].fmt;
                    return 0;
                }
                return 1;
            }
            if (ctrl) {
                if (vk == UWP_VK_N) {
                    return uwp_sticky_dispatch_command(app, IDC_NOTE_NEW) ? 0 : 1;
                }
                if (vk == UWP_VK_B) {
                    return uwp_sticky_dispatch_command(app, IDC_FMT_BOLD) ? 0 : 1;
                }
                if (vk == UWP_VK_I) {
                    return uwp_sticky_dispatch_command(app, IDC_FMT_ITALIC) ? 0 : 1;
                }
                if (vk == UWP_VK_U) {
                    return uwp_sticky_dispatch_command(app, IDC_FMT_UNDERLINE) ? 0 : 1;
                }
                if (vk == UWP_VK_T) {
                    return uwp_sticky_dispatch_command(app, IDC_FMT_STRIKE) ? 0 : 1;
                }
                if (vk == UWP_VK_L && shift) {
                    return uwp_sticky_dispatch_command(app, IDC_FMT_BULLET) ? 0 : 1;
                }
                if (vk == UWP_VK_D) {
                    return uwp_sticky_dispatch_command(app, IDC_MENU_DELETE_NOTE) ? 0 : 1;
                }
                if (vk == UWP_VK_F) {
                    return uwp_sticky_dispatch_command(app, IDC_SEARCH_EDIT) ? 0 : 1;
                }
                if (vk == UWP_VK_H) {
                    return uwp_sticky_dispatch_command(app, IDC_NOTE_LIST_TOGGLE) ? 0 : 1;
                }
            }
            return 1;
        }

        default:
            return 1;
    }
}

/* Public entry point to prevent unused-function warnings in standalone C11 builds. */
int uwp_sticky_notes_reference_selftest(void) {
    UwpStickyApp app;
    uwp_sticky_wndproc(&app, UWP_WM_CREATE, 0u, 0);
    if (app.note_count != 6u) {
        return 1;
    }
    if (uwp_sticky_note_word_count(&app.notes[0]) == 0u ||
        uwp_sticky_note_char_count(&app.notes[0]) == 0u) {
        return 2;
    }
    UwpNotePalette pal = uwp_note_color_palette(NOTE_COLOR_YELLOW);
    if (pal.header_rgba[3] != 0xFFu) {
        return 3;
    }
    if (uwp_sticky_wndproc(&app, UWP_WM_COMMAND, IDC_NOTE_NEW, 0) != 0) {
        return 4;
    }
    if (uwp_sticky_wndproc(&app, UWP_WM_CHAR, (uint64_t)'H', 0) != 0) {
        return 5;
    }
    if (uwp_sticky_wndproc(&app, UWP_WM_KEYDOWN, UWP_VK_B, UWP_KEY_MOD_CTRL) != 0) {
        return 6;
    }
    if (uwp_sticky_wndproc(&app, UWP_WM_KEYDOWN, UWP_VK_L, UWP_KEY_MOD_CTRL | UWP_KEY_MOD_SHIFT) != 0) {
        return 7;
    }
    return 0;
}
