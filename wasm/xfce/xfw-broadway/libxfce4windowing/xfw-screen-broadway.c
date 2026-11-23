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

#include <gdk/gdk.h>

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
    GList *windows;  /* opening order */
    GList *windows_stacked;  /* bottom-most first */
    guint32 active_id;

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
}

static void
xfw_screen_broadway_finalize(GObject *obj) {
    XfwScreenBroadway *bscreen = XFW_SCREEN_BROADWAY(obj);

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
    g_hash_table_destroy(bscreen->windows_by_id);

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

static void
toplevel_info(gpointer data, const XfwBroadwayToplevelInfo *info) {
    XfwScreenBroadway *bscreen = XFW_SCREEN_BROADWAY(data);
    XfwScreen *screen = XFW_SCREEN(bscreen);
    XfwWindowBroadway *window = g_hash_table_lookup(bscreen->windows_by_id, GUINT_TO_POINTER(info->id));

    if (window != NULL) {
        _xfw_window_broadway_update(window, info);
        return;
    }

    window = _xfw_window_broadway_new(screen, info);
    g_hash_table_insert(bscreen->windows_by_id, GUINT_TO_POINTER(info->id), window);
    bscreen->windows = g_list_append(bscreen->windows, window);
    /* the stacking message that follows puts it in its place */
    bscreen->windows_stacked = g_list_append(bscreen->windows_stacked, window);
    g_signal_connect(window, "closed", G_CALLBACK(window_closed), bscreen);

    _xfw_window_broadway_mark_opened(window);
    g_signal_emit_by_name(screen, "window-opened", window);
    if (xfw_window_get_state(XFW_WINDOW(window)) & XFW_WINDOW_STATE_ACTIVE) {
        bscreen->active_id = info->id;
        _xfw_screen_set_active_window(screen, XFW_WINDOW(window));
    }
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

    g_object_ref(window);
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

    if (active_id != bscreen->active_id) {
        XfwWindowBroadway *previous = g_hash_table_lookup(bscreen->windows_by_id, GUINT_TO_POINTER(bscreen->active_id));
        XfwWindowBroadway *active = g_hash_table_lookup(bscreen->windows_by_id, GUINT_TO_POINTER(active_id));

        bscreen->active_id = active_id;
        /* the new window first, so XfwScreen::active-window-changed is
         * emitted once, with the previous window */
        if (active != NULL) {
            _xfw_window_broadway_set_active(active, TRUE);
        }
        if (previous != NULL) {
            _xfw_window_broadway_set_active(previous, FALSE);
        }
        if (active == NULL && xfw_screen_get_active_window(XFW_SCREEN(bscreen)) != NULL) {
            _xfw_screen_set_active_window(XFW_SCREEN(bscreen), NULL);
        }
    }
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
