// Platform-independent half of the DOM-ops API (client/include/html_dom.h):
// the inline-handler table, the non-inline listeners, dispatch by name, the
// setTimeout-style timers and the native storage fallback. The DOM operations
// themselves live in the backend (engine/engine.c natively, web_dom.c under
// Emscripten); both call html_ui_dispatch()/html_ui_dispatch_listener() when
// the page produces an event and html_timers_tick() once per frame.
#include "html_dom.h"
#include "../engine/vh_platform.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// The [ui] handler / [ui] listener traces are a log, not errors: stderr natively; on the web stdout
// (console.log), because Emscripten sends stderr to console.error and every click would read as one.
#ifdef __EMSCRIPTEN__
#define KN_UI_TRACE stdout
#else
#define KN_UI_TRACE stderr
#endif


// --------------------------------------------------------------------------- page contexts

// Every page has its own handler table, listeners and timers (html_ui.h "Pages"):
// context 0 belongs to the game page (index.html, alive for the whole session),
// context 1 to the other page shown (social/editor/viewer), cleared each time a fresh
// document is loaded. Only the current page's timers run.
#define HTML_MAX_LISTENERS 16

typedef struct {
    char elem_id[48];  // "" = window/document
    char type[24];
    HtmlHandlerFn fn;
} HtmlListener;

typedef struct {
    int id;
    double due_ms;
    void (*fn)(void *user);
    void *user;
} HtmlTimer;

typedef struct {
    const HtmlHandlerEntry *handlers;
    size_t handler_count;
    void *handler_user;
    HtmlHandlerFn handler_fallback;
    HtmlListener listeners[HTML_MAX_LISTENERS];
    int listener_count;
    HtmlTimer *timers;
    int timer_count;
    int timer_capacity;
} HtmlDomContext;

static HtmlDomContext g_contexts[2];
static HtmlDomContext *g_ctx = &g_contexts[0];

// Called by html_ui.c (html_ui_init / html_ui_load_page).
void html_dom_core_select_page(int base_page, int fresh);
void html_dom_core_select_page(const int base_page, const int fresh) {
    g_ctx = &g_contexts[base_page ? 0 : 1];
    if (fresh) {
        HtmlTimer *timers = g_ctx->timers;
        const int capacity = g_ctx->timer_capacity;
        memset(g_ctx, 0, sizeof(*g_ctx));
        g_ctx->timers = timers; // keep the allocation, drop the pending timers
        g_ctx->timer_capacity = capacity;
    }
}

// --------------------------------------------------------------------------- handlers

static const char *g_current_handler;  // normalised name while a handler/fallback runs

const char *html_ui_current_handler(void) {
    return g_current_handler;
}

static int g_stop_propagation;

void html_ui_stop_propagation(void) { g_stop_propagation = 1; }

int html_ui_take_stop_propagation(void) {
    const int stop = g_stop_propagation;
    g_stop_propagation = 0;
    return stop;
}

void html_ui_set_handlers(const HtmlHandlerEntry *table, const size_t count, void *user, const HtmlHandlerFn fallback) {
    g_ctx->handlers = table;
    g_ctx->handler_count = table ? count : 0;
    g_ctx->handler_user = user;
    g_ctx->handler_fallback = fallback;
}

// "windows[0].changeTab" -> "windows.0.changeTab"; "return showWindow" -> "showWindow";
// surrounding whitespace dropped. Output is truncated to n-1 bytes.
static void normalise_handler_name(const char *name, char *out, const size_t n) {
    size_t len = 0;
    if (!name) name = "";
    while (*name == ' ' || *name == '\t' || *name == '\n' || *name == '\r') name++;
    if (!strncmp(name, "return ", 7)) {
        name += 7;
        while (*name == ' ') name++;
    }

    for (; *name && len + 1 < n; name++) {
        char c = *name;
        if (c == '[') c = '.';
        else if (c == ']') {
            // "windows[0].x": the ']' is followed by '.', keep a single dot.
            if (name[1] == '.') name++;
            c = '.';
            if (len && out[len - 1] == '.') continue;
        }
        if (c == ' ' || c == '\t' || c == '(' || c == ';') break;
        out[len++] = c;
    }
    while (len && (out[len - 1] == ' ' || out[len - 1] == '\t' || out[len - 1] == '.')) len--;
    out[len] = 0;
}

// html_ui_add_handler: run-time handlers of the game page (context 0)
#define HTML_MAX_ADDED_HANDLERS 32 // the end screen, notices, K.P.D replays, KrunkScript, Strike... (8 dropped the replay bar's)
static HtmlHandlerEntry g_added_handlers[HTML_MAX_ADDED_HANDLERS];
static char g_added_names[HTML_MAX_ADDED_HANDLERS][48];

void html_ui_add_handler(const char *name, const HtmlHandlerFn fn) {
    if (!name || !*name) return;
    int free_slot = -1;
    for (int i = 0; i < HTML_MAX_ADDED_HANDLERS; i++) {
        if (g_added_handlers[i].name && !strcmp(g_added_handlers[i].name, name)) {
            g_added_handlers[i].fn = fn;
            if (!fn) g_added_handlers[i].name = NULL;
            return;
        }
        if (!g_added_handlers[i].name && free_slot < 0) free_slot = i;
    }
    if (!fn) return;
    if (free_slot < 0) {
        fprintf(stderr, "[ui] html_ui_add_handler %s: table full (HTML_MAX_ADDED_HANDLERS)\n", name);
        return;
    }
    snprintf(g_added_names[free_slot], sizeof(g_added_names[free_slot]), "%s", name);
    g_added_handlers[free_slot] = (HtmlHandlerEntry) {g_added_names[free_slot], fn};
}

static const HtmlHandlerEntry *find_handler(const char *name) {
    if (g_ctx == &g_contexts[0]) {
        for (int i = 0; i < HTML_MAX_ADDED_HANDLERS; i++) {
            if (g_added_handlers[i].name && g_added_handlers[i].fn && !strcmp(g_added_handlers[i].name, name)) return &g_added_handlers[i];
        }
    }
    for (size_t i = 0; i < g_ctx->handler_count; i++) {
        if (g_ctx->handlers[i].name && !strcmp(g_ctx->handlers[i].name, name)) return &g_ctx->handlers[i];
    }
    return NULL;
}

static int quiet_event_type(const char *type) {
    // Hover handlers (playTick on 98 elements) fire on every mouse move: keep them out of the log.
    return type && (!strcmp(type, "mouseenter") || !strcmp(type, "mouseover") || !strcmp(type, "mousemove") || !strcmp(type, "wheel"));
}

static void log_dispatch(const char *name, const HtmlEvent *ev, const HtmlArg *args, const int argc, const int handled) {
    if (ev && quiet_event_type(ev->type)) return;
    fprintf(KN_UI_TRACE, "[ui] handler %s(", name);
    for (int i = 0; i < argc; i++) {
        const HtmlArg *a = &args[i];
        if (i) fputs(", ", KN_UI_TRACE);
        switch (a->kind) {
            case HTML_ARG_NUM: fprintf(KN_UI_TRACE, "%g", a->num); break;
            case HTML_ARG_STR: fprintf(KN_UI_TRACE, "'%s'", a->str ? a->str : ""); break;
            case HTML_ARG_BOOL: fputs(a->num != 0 ? "true" : "false", KN_UI_TRACE); break;
            case HTML_ARG_THIS: fputs("this", KN_UI_TRACE); break;
            case HTML_ARG_THIS_VALUE: fputs("this.value", KN_UI_TRACE); break;
            case HTML_ARG_THIS_CHECKED: fputs("this.checked", KN_UI_TRACE); break;
            case HTML_ARG_EVENT: fputs("event", KN_UI_TRACE); break;
        }
    }
    fprintf(KN_UI_TRACE, ") %s target=%u%s\n", ev && ev->type ? ev->type : "?", ev ? ev->target : 0u,
            handled ? "" : " [unhandled]");
}

int html_ui_dispatch(const char *handler_name, const HtmlEvent *ev, const HtmlArg *args, const int argc) {
    char name[128];
    g_stop_propagation = 0; // a request is only good for the dispatch that made it
    normalise_handler_name(handler_name, name, sizeof(name));
    if (!name[0]) return 1;

    HtmlEvent local = {0};
    if (ev) local = *ev;
    if (!local.type) local.type = "";
    if (!local.value) local.value = "";
    if (!args) {
        static const HtmlArg none = {HTML_ARG_NUM, 0, NULL};
        args = &none;
    }
    const int n = argc > 0 ? argc : 0;

    const HtmlHandlerEntry *entry = find_handler(name);
    if (!entry && !strncmp(name, "window.", 7)) {
        // onkeyup="window.searchProfile()" calls the global searchProfile; "window.open" stays.
        memmove(name, name + 7, strlen(name + 7) + 1);
        entry = find_handler(name);
    }
    if (entry && entry->fn) {
        log_dispatch(name, &local, args, n, 1);
        const char *outer = g_current_handler;
        g_current_handler = name;
        const int r = entry->fn(g_ctx->handler_user, &local, args, n);
        g_current_handler = outer;
        return r ? 1 : 0;
    }
    if (g_ctx->handler_fallback) {
        log_dispatch(name, &local, args, n, 1);
        const char *outer = g_current_handler;
        g_current_handler = name;
        const int r = g_ctx->handler_fallback(g_ctx->handler_user, &local, args, n);
        g_current_handler = outer;
        return r ? 1 : 0;
    }
    log_dispatch(name, &local, args, n, 0);
    return 1;
}

// --------------------------------------------------------------------------- listeners


static HtmlListener *find_listener(const char *elem_id, const char *type) {
    if (!elem_id) elem_id = "";
    if (!type) type = "";
    for (int i = 0; i < g_ctx->listener_count; i++) {
        if (!strcmp(g_ctx->listeners[i].elem_id, elem_id) && !strcmp(g_ctx->listeners[i].type, type)) return &g_ctx->listeners[i];
    }
    return NULL;
}

void html_ui_set_listener(const char *elem_id, const char *type, const HtmlHandlerFn fn) {
    if (!type || !*type) return;
    if (!elem_id) elem_id = "";

    HtmlListener *l = find_listener(elem_id, type);
    if (l) {
        l->fn = fn;
        return;
    }
    if (!fn) return;
    if (g_ctx->listener_count == HTML_MAX_LISTENERS) {
        fprintf(stderr, "[ui] too many listeners, '%s' %s not set\n", elem_id, type);
        return;
    }
    l = &g_ctx->listeners[g_ctx->listener_count++];
    snprintf(l->elem_id, sizeof(l->elem_id), "%s", elem_id);
    snprintf(l->type, sizeof(l->type), "%s", type);
    l->fn = fn;
}

int html_ui_dispatch_listener(const char *elem_id, const HtmlEvent *ev) {
    if (!ev || !ev->type) return 1;
    HtmlEvent local = *ev;
    if (!local.value) local.value = "";

    const HtmlListener *l = find_listener(elem_id, local.type);
    const int handled = l && l->fn;
    if (!quiet_event_type(local.type) && strcmp(local.type, "resize") != 0) {
        fprintf(KN_UI_TRACE, "[ui] listener %s %s target=%u key=%d button=%d%s\n",
                elem_id && *elem_id ? elem_id : "window", local.type, local.target, local.key, local.button,
                handled ? "" : " [unhandled]");
    }
    if (!handled) return 1;
    return l->fn(g_ctx->handler_user, &local, NULL, 0) ? 1 : 0;
}

// --------------------------------------------------------------------------- keys

int html_key_is_enter(const int key) {
    return key == 257 /* GLFW_KEY_ENTER */ || key == 335 /* GLFW_KEY_KP_ENTER */ || key == 13 /* DOM */;
}

int html_key_is_escape(const int key) {
    return key == 256 /* GLFW_KEY_ESCAPE */ || key == 27 /* DOM */;
}

// --------------------------------------------------------------------------- timers

static int g_timer_next_id = 1;
static double g_timer_now_ms;
static int g_timer_now_valid;

int html_timer_add(const double ms, void (*fn)(void *user), void *user) {
    if (!fn) return 0;
    if (g_ctx->timer_count == g_ctx->timer_capacity) {
        const int capacity = g_ctx->timer_capacity ? g_ctx->timer_capacity * 2 : 16;
        HtmlTimer *grown = realloc(g_ctx->timers, sizeof(HtmlTimer) * (size_t) capacity);
        if (!grown) return 0;
        g_ctx->timers = grown;
        g_ctx->timer_capacity = capacity;
    }
    HtmlTimer *t = &g_ctx->timers[g_ctx->timer_count++];
    t->id = g_timer_next_id++;
    if (g_timer_next_id <= 0) g_timer_next_id = 1;
    // Before the first tick the clock origin is unknown: timers added then are relative
    // to the first tick, like setTimeout before the page's first frame.
    t->due_ms = (g_timer_now_valid ? g_timer_now_ms : 0.0) + (ms > 0 ? ms : 0);
    t->fn = fn;
    t->user = user;
    return t->id;
}

void html_timer_cancel(const int id) {
    if (id <= 0) return;
    for (int i = 0; i < g_ctx->timer_count; i++) {
        if (g_ctx->timers[i].id == id) {
            g_ctx->timers[i] = g_ctx->timers[g_ctx->timer_count - 1];
            g_ctx->timer_count--;
            return;
        }
    }
}

double html_timer_now_ms(void) {
    return g_timer_now_valid ? g_timer_now_ms : -1.0;
}

void html_timers_tick(const double now_ms) {
    if (!g_timer_now_valid) {
        // Rebase timers created before the first tick onto the real clock.
        for (int i = 0; i < g_ctx->timer_count; i++) g_ctx->timers[i].due_ms += now_ms;
        g_timer_now_valid = 1;
    }
    g_timer_now_ms = now_ms;

    // Fire in due order; a callback may add or cancel timers, so rescan after each one
    // and never fire timers created during this tick (their due time is >= now).
    for (;;) {
        int best = -1;
        for (int i = 0; i < g_ctx->timer_count; i++) {
            if (g_ctx->timers[i].due_ms <= now_ms && (best < 0 || g_ctx->timers[i].due_ms < g_ctx->timers[best].due_ms)) best = i;
        }
        if (best < 0) break;
        const HtmlTimer fired = g_ctx->timers[best];
        g_ctx->timers[best] = g_ctx->timers[g_ctx->timer_count - 1];
        g_ctx->timer_count--;
        fired.fn(fired.user);
    }
}

// --------------------------------------------------------------------------- storage
// vibe-html: localStorage is an in-memory table per process. KrunkNative wrote one file per key
// under ~/.config/krunknative; a vibe-html host that needs persistence reads and writes the
// table through html_storage_get / html_storage_set itself.

typedef struct StorageItem {
    char *key, *value;
} StorageItem;

static StorageItem *g_storage;
static size_t g_storage_n, g_storage_cap;

static char *dup_str(const char *s) {
    const size_t n = strlen(s);
    char *d = malloc(n + 1);
    if (d) memcpy(d, s, n + 1);
    return d;
}

static StorageItem *storage_find(const char *key) {
    for (size_t i = 0; i < g_storage_n; i++)
        if (!strcmp(g_storage[i].key, key)) return &g_storage[i];
    return NULL;
}

int html_channel_open(const char *name) { (void) name; return 0; }
void html_channel_post(const char *name, const char *text) { (void) name; (void) text; }
char *html_channel_take(const char *name) { (void) name; return NULL; }

int html_storage_get(const char *key, char *buf, const size_t n) {
    const StorageItem *it = key ? storage_find(key) : NULL;
    if (!it) return -1;
    const size_t len = strlen(it->value);
    if (buf && n) {
        const size_t want = len < n - 1 ? len : n - 1;
        memcpy(buf, it->value, want);
        buf[want] = 0;
    }
    return (int) len;
}

void html_storage_set(const char *key, const char *value) {
    if (!key) return;
    StorageItem *it = storage_find(key);
    if (!value) {
        if (!it) return;
        free(it->key);
        free(it->value);
        *it = g_storage[--g_storage_n];
        return;
    }
    char *v = dup_str(value);
    if (!v) return;
    if (it) {
        free(it->value);
        it->value = v;
        return;
    }
    if (g_storage_n == g_storage_cap) {
        const size_t cap = g_storage_cap ? g_storage_cap * 2 : 16;
        StorageItem *items = realloc(g_storage, cap * sizeof *items);
        if (!items) { free(v); return; }
        g_storage = items;
        g_storage_cap = cap;
    }
    char *k = dup_str(key);
    if (!k) { free(v); return; }
    g_storage[g_storage_n++] = (StorageItem){k, v};
}

// --------------------------------------------------------------------------- page address + clipboard

int html_page_query(char *buf, const size_t n) {
    if (buf && n) buf[0] = 0;
    return -1;
}

void html_page_set_url(const char *href, const int push) {
    (void) href;
    (void) push;
}

void html_page_origin(char *buf, const size_t n) {
    if (buf && n) buf[0] = 0;
}

void html_clipboard_write(const char *text) { vh_clipboard_set(text); }

void html_clipboard_read(const HtmlClipboardFn fn, void *user) {
    if (fn) fn(user, vh_clipboard_get());
}

int html_push_supported(void) { return 0; }
int html_push_permission(void) { return 0; }

void html_push_subscribe(const char *vapid_public_key_b64url, const HtmlPushFn fn, void *user) {
    (void) vapid_public_key_b64url;
    if (fn) fn(user, NULL);
}

void html_push_current(const HtmlPushFn fn, void *user) {
    if (fn) fn(user, NULL);
}

void html_push_listen(const char *vapid_key, const HtmlPushEventFn fn, void *user) {
    (void) vapid_key;
    (void) fn;
    (void) user;
}

void html_push_unsubscribe(const HtmlPushFn fn, void *user) {
    if (fn) fn(user, NULL);
}

// No game asset host: an asset URL is page-relative.
void html_dom_asset_url(const char *path, char *out, const size_t n) {
    if (!out || !n) return;
    while (path && path[0] == '.' && path[1] == '/') path += 2;
    while (path && path[0] == '/') path++;
    snprintf(out, n, "%s", path ? path : "");
}
