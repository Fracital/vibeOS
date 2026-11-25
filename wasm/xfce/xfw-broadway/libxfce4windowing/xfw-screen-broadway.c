/*
 * libxfce4windowing Broadway backend: the screen.
 *
 * XfwScreenBroadway opens a manager connection to broadwayd (the display
 * server of GDK's Broadway backend) and turns its toplevel messages into
 * XfwWindow objects: every toplevel of every client of that broadwayd,
 * whichever process or wasm module it runs in. broadwayd has one seat, one
 * monitor per browser page and no workspaces, so the screen uses
 * upstream's dummy single-workspace manager, as the Wayland backend does
 * when the compositor lacks ext_workspace_manager_v1.
 *
 * Structure follows xfw-screen-wayland.c; the show-desktop logic is
 * Wayland's (minimize every window, restore them and the active window).
 *
 * Copyright (c) 2026 vibeOS contributors.
 *
 * This library is free software; you can redistribute it and/or
 * modify it under the terms of the GNU Lesser General Public
 * License as published by the Free Software Foundation; either
 * version 2.1 of the License, or (at your option) any later version.
 */

#ifdef HAVE_CONFIG_H
#include "config.h"
#endif

#include <string.h>

#include <gdk/gdk.h>
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

#include "libxfce4windowing-private.h"
#include "xfw-monitor-broadway.h"
#include "xfw-screen-broadway.h"
#include "xfw-screen-private.h"
#include "xfw-seat-broadway.h"
#include "xfw-util.h"
#include "xfw-window-broadway.h"
#include "xfw-workspace-group.h"
#include "xfw-workspace-manager-dummy.h"
#include "xfw-workspace-manager.h"

struct _XfwScreenBroadway {
    XfwScreen parent;

    GdkDisplay *display;
    GdkScreen *gdk_screen;
    XfwBroadwayConnection *connection;

    GHashTable *windows_by_id;  /* toplevel id -> XfwWindowBroadway (owned) */
    GHashTable *host_windows;  /* HTML window id -> XfwWindowBroadway (borrowed) */
    GHashTable *host_sync;  /* ids in the current native shell update (owned) */
    guint32 next_host_id;
    gboolean host_subscribed;
    GList *windows;  /* opening order */
    GList *windows_stacked;  /* bottom-most first */
    guint32 active_id;
    /* the inputs of active_id (update_active ()): the normal window that has
     * broadwayd's focus, and the HTML window the page's last native shell
     * update marked active (0: none) */
    guint32 focus_id;
    guint32 host_active_id;
    guint32 host_active_pending;
    /* toplevel id -> GdkRectangle (owned) of each mapped panel that reserves
     * its screen edge (BROADWAY_TOPLEVEL_STATE_STRUTS) */
    GHashTable *struts;

    struct {
        GList *minimized;
        XfwWindow *was_active;
    } show_desktop_data;
};

static void xfw_screen_broadway_constructed(GObject *obj);
static void xfw_screen_broadway_finalize(GObject *obj);
static GList *xfw_screen_broadway_get_windows(XfwScreen *screen);
static GList *xfw_screen_broadway_get_windows_stacked(XfwScreen *screen);
static void xfw_screen_broadway_set_show_desktop(XfwScreen *screen, gboolean show);

static void show_desktop_disconnect(gpointer object, gpointer data);

static void toplevel_info(gpointer data, const XfwBroadwayToplevelInfo *info);
static void toplevel_icon(gpointer data, guint32 id, guint32 width, guint32 height, const guint8 *rgba);
static void toplevel_removed(gpointer data, guint32 id);
static void remove_window(XfwScreenBroadway *bscreen, XfwWindowBroadway *window);
static void toplevel_stacking(gpointer data, guint32 active_id, guint32 screen_width, guint32 screen_height, guint32 n_ids, const guint32 *ids);
static void connection_lost(gpointer data, const GError *error);

static const XfwBroadwayConnectionHandlers connection_handlers = {
    .toplevel = toplevel_info,
    .icon = toplevel_icon,
    .removed = toplevel_removed,
    .stacking = toplevel_stacking,
    .lost = connection_lost,
};

G_DEFINE_FINAL_TYPE(XfwScreenBroadway, xfw_screen_broadway, XFW_TYPE_SCREEN)

static XfwScreenBroadway *native_shell_screen = NULL;

static void
xfw_screen_broadway_class_init(XfwScreenBroadwayClass *klass) {
    GObjectClass *gklass = G_OBJECT_CLASS(klass);
    gklass->constructed = xfw_screen_broadway_constructed;
    gklass->finalize = xfw_screen_broadway_finalize;

    XfwScreenClass *screen_class = XFW_SCREEN_CLASS(klass);
    screen_class->get_windows = xfw_screen_broadway_get_windows;
    screen_class->get_windows_stacked = xfw_screen_broadway_get_windows_stacked;
    screen_class->set_show_desktop = xfw_screen_broadway_set_show_desktop;
}

static void
xfw_screen_broadway_init(XfwScreenBroadway *screen) {
    screen->windows_by_id = g_hash_table_new_full(g_direct_hash, g_direct_equal, NULL, g_object_unref);
    screen->host_windows = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, NULL);
    screen->struts = g_hash_table_new_full(g_direct_hash, g_direct_equal, NULL, g_free);
    screen->next_host_id = 0x80000000u;
}

/* Broadway has no _NET_WM_STRUT_PARTIAL, so the panel publishes that it
 * reserves its edge as a toplevel state bit (vibeos-gtk-frame.c) and its
 * geometry is the strut. The monitors' work areas follow every change of
 * that set, as xfw-monitor-x11.c follows _NET_WORKAREA. INFO is NULL for a
 * removed toplevel. */
static void
update_strut(XfwScreenBroadway *bscreen, guint32 id, const XfwBroadwayToplevelInfo *info) {
    GdkRectangle *previous = g_hash_table_lookup(bscreen->struts, GUINT_TO_POINTER(id));
    gboolean reserves = info != NULL
                        && info->type_hint == GDK_WINDOW_TYPE_HINT_DOCK
                        && (info->state & BROADWAY_TOPLEVEL_STATE_MAPPED)
                        && !(info->state & BROADWAY_TOPLEVEL_STATE_MINIMIZED)
                        && (info->state & BROADWAY_TOPLEVEL_STATE_STRUTS);

    if (reserves) {
        if (previous != NULL && gdk_rectangle_equal(previous, &info->geometry)) {
            return;
        }
        g_hash_table_insert(bscreen->struts, GUINT_TO_POINTER(id), g_memdup2(&info->geometry, sizeof(GdkRectangle)));
    } else if (!g_hash_table_remove(bscreen->struts, GUINT_TO_POINTER(id))) {
        return;
    }
    _xfw_monitor_broadway_refresh(XFW_SCREEN(bscreen), bscreen->display);
}

void
_xfw_screen_broadway_get_workarea(XfwScreenBroadway *bscreen, const GdkRectangle *geometry, GdkRectangle *workarea) {
    gint top = 0, bottom = 0, left = 0, right = 0;
    GHashTableIter iter;
    gpointer value;

    /* the edge a panel touches, as nativePanelWorkarea () in
     * src/dom/desktop.ts measures it for maximized vibeOS windows */
    g_hash_table_iter_init(&iter, bscreen->struts);
    while (g_hash_table_iter_next(&iter, NULL, &value)) {
        const GdkRectangle *panel = value;
        gint panel_right = panel->x + panel->width;
        gint panel_bottom = panel->y + panel->height;
        gint geometry_right = geometry->x + geometry->width;
        gint geometry_bottom = geometry->y + geometry->height;

        if (panel_right <= geometry->x || panel->x >= geometry_right
            || panel_bottom <= geometry->y || panel->y >= geometry_bottom) {
            continue;
        }
        if (panel->width >= panel->height) {
            if (panel->y <= geometry->y) {
                top = MAX(top, panel_bottom - geometry->y);
            } else if (panel_bottom >= geometry_bottom) {
                bottom = MAX(bottom, geometry_bottom - panel->y);
            }
        } else {
            if (panel->x <= geometry->x) {
                left = MAX(left, panel_right - geometry->x);
            } else if (panel_right >= geometry_right) {
                right = MAX(right, geometry_right - panel->x);
            }
        }
    }
    workarea->x = geometry->x + left;
    workarea->y = geometry->y + top;
    workarea->width = MAX(1, geometry->width - left - right);
    workarea->height = MAX(1, geometry->height - top - bottom);
}

static void
gdk_monitors_changed(XfwScreenBroadway *bscreen) {
    _xfw_monitor_broadway_refresh(XFW_SCREEN(bscreen), bscreen->display);
}

static void
gdk_monitor_added_or_removed(GdkDisplay *display, GdkMonitor *monitor, XfwScreenBroadway *bscreen) {
    gdk_monitors_changed(bscreen);
}

static void
gdk_screen_changed(GdkScreen *gdk_screen, XfwScreenBroadway *bscreen) {
    gdk_monitors_changed(bscreen);
}

static void
native_shell_start(XfwScreenBroadway *screen) {
#ifdef __EMSCRIPTEN__
    /* the panel's tasklist, and external panel plugins in the panel's
     * wrapper (Docklike), list the page's HTML windows; other programs
     * that link libxfce4windowing need only their own display's windows */
    if (g_strcmp0(g_get_prgname(), "xfce4-panel") != 0 && g_strcmp0(g_get_prgname(), "wrapper-2.0") != 0) {
        return;
    }
    screen->host_subscribed = MAIN_THREAD_EM_ASM_INT({
        if (!Module.nativeShell) return 0;
        Module.nativeShell.subscribe();
        return 1;
    });
    if (screen->host_subscribed) {
        native_shell_screen = screen;
    }
#endif
}

static void
native_shell_stop(XfwScreenBroadway *screen) {
#ifdef __EMSCRIPTEN__
    if (screen->host_subscribed) {
        MAIN_THREAD_EM_ASM({
            if (Module.nativeShell) Module.nativeShell.unsubscribe();
        });
    }
#endif
    if (native_shell_screen == screen) {
        native_shell_screen = NULL;
    }
}

static void
xfw_screen_broadway_constructed(GObject *obj) {
    XfwScreen *screen = XFW_SCREEN(obj);
    XfwScreenBroadway *bscreen = XFW_SCREEN_BROADWAY(obj);
    GError *error = NULL;

    G_OBJECT_CLASS(xfw_screen_broadway_parent_class)->constructed(obj);

    bscreen->gdk_screen = _xfw_screen_get_gdk_screen(screen);
    bscreen->display = gdk_screen_get_display(bscreen->gdk_screen);

    _xfw_screen_seat_added(screen, XFW_SEAT(_xfw_seat_broadway_new(gdk_display_get_default_seat(bscreen->display))));

    _xfw_monitor_broadway_refresh(screen, bscreen->display);
    g_signal_connect(bscreen->display, "monitor-added", G_CALLBACK(gdk_monitor_added_or_removed), bscreen);
    g_signal_connect(bscreen->display, "monitor-removed", G_CALLBACK(gdk_monitor_added_or_removed), bscreen);
    /* broadwayd resizes the Broadway monitor in place when the page is resized */
    g_signal_connect(bscreen->gdk_screen, "size-changed", G_CALLBACK(gdk_screen_changed), bscreen);
    g_signal_connect(bscreen->gdk_screen, "monitors-changed", G_CALLBACK(gdk_screen_changed), bscreen);

    _xfw_screen_set_workspace_manager(screen, _xfw_workspace_manager_dummy_new(screen));

    bscreen->connection = _xfw_broadway_connection_new(&connection_handlers, bscreen, &error);
    if (bscreen->connection == NULL) {
        g_warning("Unable to connect to broadwayd to list windows: %s", error->message);
        g_clear_error(&error);
    } else if (!_xfw_broadway_connection_watch(bscreen->connection, bscreen->display, &error)) {
        g_warning("Unable to list Broadway windows: %s", error->message);
        g_clear_error(&error);
        g_clear_pointer(&bscreen->connection, _xfw_broadway_connection_free);
    }

    native_shell_start(bscreen);
}

static void
xfw_screen_broadway_finalize(GObject *obj) {
    XfwScreenBroadway *bscreen = XFW_SCREEN_BROADWAY(obj);

    native_shell_stop(bscreen);
    g_signal_handlers_disconnect_by_data(bscreen->display, bscreen);
    g_signal_handlers_disconnect_by_data(bscreen->gdk_screen, bscreen);
    g_clear_pointer(&bscreen->connection, _xfw_broadway_connection_free);

    g_list_foreach(bscreen->show_desktop_data.minimized, show_desktop_disconnect, bscreen);
    g_list_free(bscreen->show_desktop_data.minimized);
    for (GList *l = bscreen->windows; l != NULL; l = l->next) {
        g_signal_handlers_disconnect_by_data(l->data, bscreen);
    }
    g_list_free(bscreen->windows);
    g_list_free(bscreen->windows_stacked);
    if (bscreen->host_sync != NULL) {
        g_hash_table_destroy(bscreen->host_sync);
    }
    g_hash_table_destroy(bscreen->host_windows);
    g_hash_table_destroy(bscreen->windows_by_id);
    g_hash_table_destroy(bscreen->struts);

    G_OBJECT_CLASS(xfw_screen_broadway_parent_class)->finalize(obj);
}

static GList *
xfw_screen_broadway_get_windows(XfwScreen *screen) {
    return XFW_SCREEN_BROADWAY(screen)->windows;
}

static GList *
xfw_screen_broadway_get_windows_stacked(XfwScreen *screen) {
    return XFW_SCREEN_BROADWAY(screen)->windows_stacked;
}

static void
show_desktop_state_changed(XfwWindow *window, XfwWindowState changed_mask, XfwWindowState new_state, XfwScreenBroadway *bscreen) {
    if (!(changed_mask & XFW_WINDOW_STATE_MINIMIZED)) {
        return;
    }

    if (new_state & XFW_WINDOW_STATE_MINIMIZED) {
        bscreen->show_desktop_data.minimized = g_list_prepend(bscreen->show_desktop_data.minimized, window);
    } else {
        show_desktop_disconnect(window, bscreen);
        bscreen->show_desktop_data.minimized = g_list_remove(bscreen->show_desktop_data.minimized, window);
        if (bscreen->show_desktop_data.minimized == NULL) {
            XfwScreen *screen = XFW_SCREEN(bscreen);
            if (xfw_screen_get_show_desktop(screen)) {
                _xfw_screen_set_show_desktop(screen, FALSE);
            }
            if (bscreen->show_desktop_data.was_active != NULL) {
                xfw_window_activate(bscreen->show_desktop_data.was_active, NULL, 0, NULL);
                bscreen->show_desktop_data.was_active = NULL;
            }
        }
    }
}

static void
show_desktop_closed(XfwWindow *window, XfwScreenBroadway *bscreen) {
    show_desktop_disconnect(window, bscreen);
    bscreen->show_desktop_data.minimized = g_list_remove(bscreen->show_desktop_data.minimized, window);
    if (bscreen->show_desktop_data.was_active == window) {
        bscreen->show_desktop_data.was_active = NULL;
    }
    if (bscreen->show_desktop_data.minimized == NULL) {
        _xfw_screen_set_show_desktop(XFW_SCREEN(bscreen), FALSE);
    }
}

static void
xfw_screen_broadway_set_show_desktop(XfwScreen *screen, gboolean show) {
    XfwScreenBroadway *bscreen = XFW_SCREEN_BROADWAY(screen);
    gboolean revert = TRUE;

    _xfw_screen_set_show_desktop(screen, !!show);

    // unminimize previously minimized windows
    if (!show) {
        GList *minimized = g_list_copy(bscreen->show_desktop_data.minimized);
        for (GList *lp = minimized; lp != NULL; lp = lp->next) {
            xfw_window_set_minimized(lp->data, FALSE, NULL);
        }
        g_list_free(minimized);
        return;
    }

    // forget windows minimized for a previous request that broadwayd did
    // not restore (the requests are asynchronous)
    g_list_foreach(bscreen->show_desktop_data.minimized, show_desktop_disconnect, bscreen);
    g_clear_list(&bscreen->show_desktop_data.minimized, NULL);
    bscreen->show_desktop_data.was_active = NULL;

    for (GList *lp = bscreen->windows; lp != NULL; lp = lp->next) {
        XfwWindowState state = xfw_window_get_state(lp->data);
        XfwWindowType type = xfw_window_get_window_type(lp->data);
        // panels and the desktop stay, as with X11 window managers
        if (type == XFW_WINDOW_TYPE_DOCK || type == XFW_WINDOW_TYPE_DESKTOP) {
            continue;
        }
        if (!(state & XFW_WINDOW_STATE_MINIMIZED)
            && (xfw_window_get_capabilities(lp->data) & XFW_WINDOW_CAPABILITIES_CAN_MINIMIZE) != 0)
        {
            revert = FALSE;
            g_signal_connect(lp->data, "state-changed", G_CALLBACK(show_desktop_state_changed), bscreen);
            g_signal_connect(lp->data, "closed", G_CALLBACK(show_desktop_closed), bscreen);
            if (state & XFW_WINDOW_STATE_ACTIVE) {
                bscreen->show_desktop_data.was_active = lp->data;
            }
            xfw_window_set_minimized(lp->data, TRUE, NULL);
        }
    }

    // there was no window to minimize, revert state
    if (revert) {
        _xfw_screen_set_show_desktop(screen, FALSE);
    }
}

static void
show_desktop_disconnect(gpointer object, gpointer data) {
    g_signal_handlers_disconnect_by_func(object, show_desktop_state_changed, data);
    g_signal_handlers_disconnect_by_func(object, show_desktop_closed, data);
}

static void
window_closed(XfwWindowBroadway *window, XfwScreenBroadway *bscreen) {
    XfwScreen *screen = XFW_SCREEN(bscreen);

    g_object_ref(window);
    g_signal_handlers_disconnect_by_func(window, window_closed, bscreen);
    bscreen->windows = g_list_remove(bscreen->windows, window);
    if (g_list_find(bscreen->windows_stacked, window) != NULL) {
        bscreen->windows_stacked = g_list_remove(bscreen->windows_stacked, window);
    }
    g_signal_emit_by_name(bscreen, "window-closed", window);

    if (XFW_WINDOW(window) == xfw_screen_get_active_window(screen)) {
        _xfw_screen_set_active_window(screen, NULL);
    }
    g_object_unref(window);
}

/* The active window as xfwm4 keeps _NET_ACTIVE_WINDOW. broadwayd knows only
 * its own toplevels and keeps its focus on a GTK window while the page has
 * an HTML window active (a click in an HTML window does not reach it), and
 * repeats that focus in every later stacking and toplevel message. The page
 * owns the activation of HTML windows, so an active HTML window wins;
 * otherwise the window with broadwayd's focus is active, unless it is
 * minimized. With broadwayd's word alone the tasklist kept Mousepad's
 * button active while vibeBrowser was active, and a click on it minimized
 * Mousepad. */
static guint32
effective_active_id(XfwScreenBroadway *bscreen) {
    guint32 id = bscreen->host_active_id != 0 ? bscreen->host_active_id : bscreen->focus_id;
    XfwWindowBroadway *window = id != 0 ? g_hash_table_lookup(bscreen->windows_by_id, GUINT_TO_POINTER(id)) : NULL;

    if (window == NULL || xfw_window_is_minimized(XFW_WINDOW(window))) {
        return 0;
    }
    return id;
}

/* broadwayd's focus is on ID (FOCUSED, NULL when unknown or 0). A panel
 * with the focus is no activation: xfwm4 never makes a dock the active
 * window, and a click on the tasklist leaves the active window active, so
 * that the click minimizes it. On xfdesktop's DESKTOP or on no listed window
 * no GTK window is active, as in xfwm4 after a click on the desktop. */
static void
take_focus(XfwScreenBroadway *bscreen, guint32 id, XfwWindowBroadway *focused) {
    if (focused == NULL || xfw_window_get_window_type(XFW_WINDOW(focused)) == XFW_WINDOW_TYPE_DESKTOP) {
        bscreen->focus_id = 0;
    } else if (xfw_window_get_window_type(XFW_WINDOW(focused)) != XFW_WINDOW_TYPE_DOCK) {
        bscreen->focus_id = id;
    }
}

static void
update_active(XfwScreenBroadway *bscreen) {
    XfwScreen *screen = XFW_SCREEN(bscreen);
    guint32 id = effective_active_id(bscreen);
    XfwWindowBroadway *active = id != 0 ? g_hash_table_lookup(bscreen->windows_by_id, GUINT_TO_POINTER(id)) : NULL;

    bscreen->active_id = id;
    /* the new window first, so XfwScreen::active-window-changed is emitted
     * once, with the previous window */
    if (active != NULL) {
        _xfw_window_broadway_set_active(active, TRUE);
        if (xfw_screen_get_active_window(screen) != XFW_WINDOW(active)) {
            _xfw_screen_set_active_window(screen, XFW_WINDOW(active));
        }
    }
    for (GList *l = bscreen->windows; l != NULL; l = l->next) {
        if (l->data != active && (xfw_window_get_state(XFW_WINDOW(l->data)) & XFW_WINDOW_STATE_ACTIVE) != 0) {
            _xfw_window_broadway_set_active(l->data, FALSE);
        }
    }
    if (active == NULL && xfw_screen_get_active_window(screen) != NULL) {
        _xfw_screen_set_active_window(screen, NULL);
    }
}

static void
toplevel_info(gpointer data, const XfwBroadwayToplevelInfo *info) {
    XfwScreenBroadway *bscreen = XFW_SCREEN_BROADWAY(data);
    XfwScreen *screen = XFW_SCREEN(bscreen);
    XfwWindowBroadway *window = g_hash_table_lookup(bscreen->windows_by_id, GUINT_TO_POINTER(info->id));
    XfwBroadwayToplevelInfo own = *info;
    /* broadwayd sets ACTIVE on the window with its focus: a focus signal
     * like the stacking message's. A new window can take the focus before
     * its first toplevel message, and the stacking message that named it
     * found no window. The ACTIVE bit itself is update_active ()'s. */
    gboolean focused = (info->state & BROADWAY_TOPLEVEL_STATE_ACTIVE) != 0;

    own.state &= ~BROADWAY_TOPLEVEL_STATE_ACTIVE;
    if (window != NULL && info->id == bscreen->active_id) {
        own.state |= BROADWAY_TOPLEVEL_STATE_ACTIVE;
    }
    info = &own;

    update_strut(bscreen, info->id, info);
    if (window != NULL) {
        _xfw_window_broadway_update(window, info);
    } else {
        window = _xfw_window_broadway_new(screen, info);
        g_hash_table_insert(bscreen->windows_by_id, GUINT_TO_POINTER(info->id), window);
        bscreen->windows = g_list_append(bscreen->windows, window);
        /* the stacking message that follows puts it in its place */
        bscreen->windows_stacked = g_list_append(bscreen->windows_stacked, window);
        g_signal_connect(window, "closed", G_CALLBACK(window_closed), bscreen);

        _xfw_window_broadway_mark_opened(window);
        g_signal_emit_by_name(screen, "window-opened", window);
    }
    if (focused) {
        take_focus(bscreen, info->id, window);
        update_active(bscreen);
    }
}

static void
shell_apply_begin(void) {
    if (native_shell_screen == NULL) {
        return;
    }
    if (native_shell_screen->host_sync != NULL) {
        g_hash_table_destroy(native_shell_screen->host_sync);
    }
    native_shell_screen->host_sync = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, NULL);
    native_shell_screen->host_active_pending = 0;
}

static void
shell_apply_window(const gchar *host_id,
                    const gchar *app_id,
                    const gchar *title,
                    gint x,
                    gint y,
                    gint width,
                    gint height,
                    gboolean minimized,
                    gboolean maximized,
                    gboolean active,
                    gboolean workspace_hidden) {
    XfwScreenBroadway *bscreen = native_shell_screen;
    XfwScreen *screen;
    XfwWindowBroadway *window;
    XfwBroadwayToplevelInfo info;

    if (bscreen == NULL || bscreen->host_sync == NULL || host_id == NULL || *host_id == '\0') {
        return;
    }
    // the tasklist minimizes whichever button is active, and activates a
    // minimized one. A minimized window that stays ACTIVE is minimized again.
    if (minimized) {
        active = FALSE;
    }
    g_hash_table_add(bscreen->host_sync, g_strdup(host_id));
    screen = XFW_SCREEN(bscreen);
    window = g_hash_table_lookup(bscreen->host_windows, host_id);
    memset(&info, 0, sizeof(info));
    info.client_id = 0;
    info.pid = 0;
    info.type_hint = GDK_WINDOW_TYPE_HINT_NORMAL;
    info.geometry.x = x;
    info.geometry.y = y;
    info.geometry.width = width;
    info.geometry.height = height;
    info.title = title != NULL ? title : "";
    info.app_id = app_id != NULL && *app_id != '\0' ? app_id : host_id;
    info.class_name = "vibeOS";
    if (minimized) info.state |= BROADWAY_TOPLEVEL_STATE_MINIMIZED;
    if (maximized) info.state |= BROADWAY_TOPLEVEL_STATE_MAXIMIZED;
    if (active) info.state |= BROADWAY_TOPLEVEL_STATE_ACTIVE;
    if (workspace_hidden) info.state |= BROADWAY_TOPLEVEL_STATE_SKIP_TASKBAR | BROADWAY_TOPLEVEL_STATE_SKIP_PAGER;

    if (window != NULL) {
        info.id = _xfw_window_broadway_get_id(window);
        _xfw_window_broadway_update(window, &info);
    } else {
        info.id = bscreen->next_host_id++;
        window = _xfw_window_broadway_new_host(screen, host_id, &info);
        g_hash_table_insert(bscreen->host_windows, g_strdup(host_id), window);
        g_hash_table_insert(bscreen->windows_by_id, GUINT_TO_POINTER(info.id), window);
        bscreen->windows = g_list_append(bscreen->windows, window);
        bscreen->windows_stacked = g_list_append(bscreen->windows_stacked, window);
        g_signal_connect(window, "closed", G_CALLBACK(window_closed), bscreen);
        _xfw_window_broadway_mark_opened(window);
        g_signal_emit_by_name(screen, "window-opened", window);
    }

    // the active window follows at the end of the update (update_active ())
    if (active) {
        bscreen->host_active_pending = info.id;
        if (g_list_last(bscreen->windows_stacked)->data != window) {
            bscreen->windows_stacked = g_list_remove(bscreen->windows_stacked, window);
            bscreen->windows_stacked = g_list_append(bscreen->windows_stacked, window);
            g_signal_emit_by_name(screen, "window-stacking-changed");
        }
    }
}

static void
shell_apply_end(void) {
    XfwScreenBroadway *bscreen = native_shell_screen;
    GList *left;

    if (bscreen == NULL || bscreen->host_sync == NULL) {
        return;
    }
    left = g_hash_table_get_values(bscreen->host_windows);
    for (GList *l = left; l != NULL; l = l->next) {
        XfwWindowBroadway *window = l->data;
        const gchar *host_id = _xfw_window_broadway_get_host_id(window);
        if (!g_hash_table_contains(bscreen->host_sync, host_id)) {
            remove_window(bscreen, window);
        }
    }
    g_list_free(left);
    g_hash_table_destroy(bscreen->host_sync);
    bscreen->host_sync = NULL;
    bscreen->host_active_id = bscreen->host_active_pending;
    update_active(bscreen);
}

static void
shell_apply_icon(const gchar *host_id, guint32 width, guint32 height, const guint8 *rgba) {
    XfwWindowBroadway *window;

    if (native_shell_screen == NULL || host_id == NULL) {
        return;
    }
    window = g_hash_table_lookup(native_shell_screen->host_windows, host_id);
    if (window != NULL) {
        _xfw_window_broadway_set_icon(window, width, height, rgba);
    }
}

/* The page posts shell snapshots to xfce4-panel's worker, which is not the
 * thread inside gtk_main (PROXY_TO_PTHREAD). Applying XfwWindow changes there
 * runs the tasklist's signal handlers off the GTK thread and the panel stops
 * painting, so a minimized window stays the active button and the next click
 * minimizes it again. Copy the snapshot and apply it on the GTK thread. */

typedef enum {
    SHELL_OP_BEGIN,
    SHELL_OP_WINDOW,
    SHELL_OP_END,
    SHELL_OP_ICON
} ShellOpKind;

typedef struct {
    ShellOpKind kind;
    gchar *host_id;
    gchar *app_id;
    gchar *title;
    gint x;
    gint y;
    gint width;
    gint height;
    gboolean minimized;
    gboolean maximized;
    gboolean active;
    gboolean workspace_hidden;
    guint32 icon_width;
    guint32 icon_height;
    guint8 *rgba;
} ShellOp;

static GMutex shell_mu;
static GQueue shell_ops = G_QUEUE_INIT;
static gboolean shell_scheduled = FALSE;
static gint shell_drain_depth = 0;

static void
shell_op_free(gpointer data) {
    ShellOp *op = data;

    g_free(op->host_id);
    g_free(op->app_id);
    g_free(op->title);
    g_free(op->rgba);
    g_free(op);
}

static gboolean
shell_drain(gpointer data) {
    for (;;) {
        GList *batch;

        g_mutex_lock(&shell_mu);
        shell_drain_depth++;
        batch = shell_ops.head;
        shell_ops.head = NULL;
        shell_ops.tail = NULL;
        shell_ops.length = 0;
        shell_scheduled = FALSE;
        if (batch == NULL) {
            shell_drain_depth--;
            g_mutex_unlock(&shell_mu);
            break;
        }
        g_mutex_unlock(&shell_mu);
        for (GList *l = batch; l != NULL; l = l->next) {
            ShellOp *op = l->data;

            switch (op->kind) {
            case SHELL_OP_BEGIN:
                shell_apply_begin();
                break;
            case SHELL_OP_WINDOW:
                shell_apply_window(op->host_id, op->app_id, op->title, op->x, op->y, op->width, op->height,
                                   op->minimized, op->maximized, op->active, op->workspace_hidden);
                break;
            case SHELL_OP_END:
                shell_apply_end();
                break;
            case SHELL_OP_ICON:
                shell_apply_icon(op->host_id, op->icon_width, op->icon_height, op->rgba);
                break;
            }
            shell_op_free(op);
        }
        g_list_free(batch);
        g_mutex_lock(&shell_mu);
        shell_drain_depth--;
        g_mutex_unlock(&shell_mu);
    }
    return G_SOURCE_REMOVE;
}

static void
shell_push(ShellOp *op) {
    GMainContext *context = g_main_context_default();
    gboolean schedule = FALSE;

    g_mutex_lock(&shell_mu);
    g_queue_push_tail(&shell_ops, op);
    if (shell_drain_depth == 0 && g_main_context_is_owner(context)) {
        g_mutex_unlock(&shell_mu);
        shell_drain(NULL);
        return;
    }
    if (shell_drain_depth == 0 && !shell_scheduled) {
        shell_scheduled = TRUE;
        schedule = TRUE;
    }
    g_mutex_unlock(&shell_mu);
    if (schedule) {
        /* above GDK's input (G_PRIORITY_DEFAULT): the page posts the state
         * a click changed before the next click reaches this process, and
         * at equal priority the tasklist could handle that click first,
         * with the old active window */
        g_main_context_invoke_full(context, G_PRIORITY_HIGH, shell_drain, NULL, NULL);
    }
}

void
vibeos_native_shell_begin(void) {
    ShellOp *op = g_new0(ShellOp, 1);

    op->kind = SHELL_OP_BEGIN;
    shell_push(op);
}

void
vibeos_native_shell_window(const gchar *host_id,
                            const gchar *app_id,
                            const gchar *title,
                            gint x,
                            gint y,
                            gint width,
                            gint height,
                            gboolean minimized,
                            gboolean maximized,
                            gboolean active,
                            gboolean workspace_hidden) {
    ShellOp *op = g_new0(ShellOp, 1);

    op->kind = SHELL_OP_WINDOW;
    op->host_id = g_strdup(host_id != NULL ? host_id : "");
    op->app_id = g_strdup(app_id != NULL ? app_id : "");
    op->title = g_strdup(title != NULL ? title : "");
    op->x = x;
    op->y = y;
    op->width = width;
    op->height = height;
    op->minimized = minimized;
    op->maximized = maximized;
    op->active = active;
    op->workspace_hidden = workspace_hidden;
    shell_push(op);
}

void
vibeos_native_shell_end(void) {
    ShellOp *op = g_new0(ShellOp, 1);

    op->kind = SHELL_OP_END;
    shell_push(op);
}

void
vibeos_native_shell_icon(const gchar *host_id, guint32 width, guint32 height, const guint8 *rgba) {
    ShellOp *op = g_new0(ShellOp, 1);
    gsize bytes = (gsize)width * (gsize)height * 4;

    op->kind = SHELL_OP_ICON;
    op->host_id = g_strdup(host_id != NULL ? host_id : "");
    op->icon_width = width;
    op->icon_height = height;
    if (width > 0 && height > 0 && rgba != NULL && bytes / 4 == (gsize)width * height) {
        op->rgba = g_malloc(bytes);
        memcpy(op->rgba, rgba, bytes);
    }
    shell_push(op);
}

static void
toplevel_icon(gpointer data, guint32 id, guint32 width, guint32 height, const guint8 *rgba) {
    XfwScreenBroadway *bscreen = XFW_SCREEN_BROADWAY(data);
    XfwWindowBroadway *window = g_hash_table_lookup(bscreen->windows_by_id, GUINT_TO_POINTER(id));

    if (window != NULL) {
        _xfw_window_broadway_set_icon(window, width, height, rgba);
    }
}

static void
remove_window(XfwScreenBroadway *bscreen, XfwWindowBroadway *window) {
    guint32 id = _xfw_window_broadway_get_id(window);
    const gchar *host_id = _xfw_window_broadway_get_host_id(window);

    g_object_ref(window);
    update_strut(bscreen, id, NULL);
    if (host_id != NULL) {
        g_hash_table_remove(bscreen->host_windows, host_id);
    }
    g_hash_table_steal(bscreen->windows_by_id, GUINT_TO_POINTER(id));
    if (bscreen->active_id == id) {
        bscreen->active_id = 0;
    }
    _xfw_window_broadway_closed(window);
    g_object_unref(window);  /* the hash table's reference */
    g_object_unref(window);
}

static void
toplevel_removed(gpointer data, guint32 id) {
    XfwScreenBroadway *bscreen = XFW_SCREEN_BROADWAY(data);
    XfwWindowBroadway *window = g_hash_table_lookup(bscreen->windows_by_id, GUINT_TO_POINTER(id));

    if (window != NULL) {
        remove_window(bscreen, window);
    }
}

static void
toplevel_stacking(gpointer data, guint32 active_id, guint32 screen_width, guint32 screen_height, guint32 n_ids, const guint32 *ids) {
    XfwScreenBroadway *bscreen = XFW_SCREEN_BROADWAY(data);
    GList *stacked = NULL;
    gboolean changed;

    for (guint32 i = 0; i < n_ids; i++) {
        XfwWindowBroadway *window = g_hash_table_lookup(bscreen->windows_by_id, GUINT_TO_POINTER(ids[i]));
        if (window != NULL && g_list_find(stacked, window) == NULL) {
            stacked = g_list_prepend(stacked, window);
        }
    }
    stacked = g_list_reverse(stacked);
    /* windows not (yet) in broadwayd's list keep their place on top */
    for (GList *l = bscreen->windows_stacked; l != NULL; l = l->next) {
        if (g_list_find(stacked, l->data) == NULL) {
            stacked = g_list_append(stacked, l->data);
        }
    }

    changed = g_list_length(stacked) != g_list_length(bscreen->windows_stacked);
    for (GList *a = stacked, *b = bscreen->windows_stacked; !changed && a != NULL; a = a->next, b = b->next) {
        changed = a->data != b->data;
    }
    g_list_free(bscreen->windows_stacked);
    bscreen->windows_stacked = stacked;
    if (changed) {
        g_signal_emit_by_name(bscreen, "window-stacking-changed");
    }

    take_focus(bscreen, active_id,
               active_id != 0 ? g_hash_table_lookup(bscreen->windows_by_id, GUINT_TO_POINTER(active_id)) : NULL);
    update_active(bscreen);
}

static void
connection_lost(gpointer data, const GError *error) {
    XfwScreenBroadway *bscreen = XFW_SCREEN_BROADWAY(data);
    GList *windows;

    g_warning("Lost the connection to broadwayd: %s", error != NULL ? error->message : "unknown error");

    g_clear_pointer(&bscreen->connection, _xfw_broadway_connection_free);
    windows = g_hash_table_get_values(bscreen->windows_by_id);
    for (GList *l = windows; l != NULL; l = l->next) {
        remove_window(bscreen, l->data);
    }
    g_list_free(windows);
}

XfwBroadwayConnection *
_xfw_screen_broadway_get_connection(XfwScreenBroadway *screen) {
    g_return_val_if_fail(XFW_IS_SCREEN_BROADWAY(screen), NULL);
    return screen->connection;
}

XfwWorkspace *
_xfw_screen_broadway_get_workspace(XfwScreenBroadway *screen) {
    XfwWorkspaceManager *workspace_manager = xfw_screen_get_workspace_manager(XFW_SCREEN(screen));
    GList *groups;
    GList *workspaces;

    if (workspace_manager == NULL) {
        return NULL;
    }
    groups = xfw_workspace_manager_list_workspace_groups(workspace_manager);
    if (groups == NULL) {
        return NULL;
    }
    workspaces = xfw_workspace_group_list_workspaces(XFW_WORKSPACE_GROUP(groups->data));
    return workspaces != NULL ? XFW_WORKSPACE(workspaces->data) : NULL;
}
