/*
 * libxfce4windowing Broadway backend: toplevel windows.
 *
 * Each XfwWindowBroadway mirrors one toplevel that broadwayd lists to its
 * manager clients: the title, application id, icon and state its GDK
 * client published, and the geometry, focus and stacking broadwayd keeps.
 * Requests go back to broadwayd as TOPLEVEL_ACTION messages. broadwayd
 * performs activation and close itself and forwards everything else to the
 * owning GDK client, which runs gdk_window_iconify (), _maximize (),
 * _fullscreen (), _move_resize () and the skip hints exactly as if its own
 * code had called them. See broadway-toplevel-protocol.h.
 *
 * Structure and signal order follow xfw-window-wayland.c.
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
#include "xfw-application-broadway.h"
#include "xfw-screen-broadway.h"
#include "xfw-screen.h"
#include "xfw-util.h"
#include "xfw-window-broadway.h"
#include "xfw-window-private.h"

struct _XfwWindowBroadway {
    XfwWindow parent;

    guint32 id;
    guint32 client_id;
    guint32 pid;
    guint32 broadway_state;
    guint32 transient_for;
    guint32 type_hint;
    gboolean opened;
    gboolean closed;
    gboolean host;
    gchar *host_id;

    const gchar *class_ids[3];
    gchar *app_id;
    gchar *class_name;
    gchar *name;
    XfwWindowType type;
    XfwWindowState state;
    XfwWindowCapabilities capabilities;
    GdkRectangle geometry;
    GList *monitors;
    XfwApplication *app;
    GIcon *icon;
};

static void xfw_window_broadway_constructed(GObject *obj);
static void xfw_window_broadway_finalize(GObject *obj);

static const gchar *const *xfw_window_broadway_get_class_ids(XfwWindow *window);
static const gchar *xfw_window_broadway_get_name(XfwWindow *window);
static GIcon *xfw_window_broadway_get_gicon(XfwWindow *window);
static XfwWindowType xfw_window_broadway_get_window_type(XfwWindow *window);
static XfwWindowState xfw_window_broadway_get_state(XfwWindow *window);
static XfwWindowCapabilities xfw_window_broadway_get_capabilities(XfwWindow *window);
static GdkRectangle *xfw_window_broadway_get_geometry(XfwWindow *window);
static XfwWorkspace *xfw_window_broadway_get_workspace(XfwWindow *window);
static GList *xfw_window_broadway_get_monitors(XfwWindow *window);
static XfwApplication *xfw_window_broadway_get_application(XfwWindow *window);
static gboolean xfw_window_broadway_activate(XfwWindow *window, XfwSeat *seat, guint64 event_timestamp, GError **error);
static gboolean xfw_window_broadway_close(XfwWindow *window, guint64 event_timestamp, GError **error);
static gboolean xfw_window_broadway_start_move(XfwWindow *window, GError **error);
static gboolean xfw_window_broadway_start_resize(XfwWindow *window, GError **error);
static gboolean xfw_window_broadway_set_geometry(XfwWindow *window, const GdkRectangle *rect, GError **error);
static gboolean xfw_window_broadway_set_button_geometry(XfwWindow *window, GdkWindow *relative_to, const GdkRectangle *rect, GError **error);
static gboolean xfw_window_broadway_move_to_workspace(XfwWindow *window, XfwWorkspace *workspace, GError **error);
static gboolean xfw_window_broadway_set_minimized(XfwWindow *window, gboolean is_minimized, GError **error);
static gboolean xfw_window_broadway_set_maximized(XfwWindow *window, gboolean is_maximized, GError **error);
static gboolean xfw_window_broadway_set_fullscreen(XfwWindow *window, gboolean is_fullscreen, GError **error);
static gboolean xfw_window_broadway_set_skip_pager(XfwWindow *window, gboolean is_skip_pager, GError **error);
static gboolean xfw_window_broadway_set_skip_tasklist(XfwWindow *window, gboolean is_skip_tasklist, GError **error);
static gboolean xfw_window_broadway_set_pinned(XfwWindow *window, gboolean is_pinned, GError **error);
static gboolean xfw_window_broadway_set_shaded(XfwWindow *window, gboolean is_shaded, GError **error);
static gboolean xfw_window_broadway_set_above(XfwWindow *window, gboolean is_above, GError **error);
static gboolean xfw_window_broadway_set_below(XfwWindow *window, gboolean is_below, GError **error);
static gboolean xfw_window_broadway_is_on_workspace(XfwWindow *window, XfwWorkspace *workspace);
static gboolean xfw_window_broadway_is_in_viewport(XfwWindow *window, XfwWorkspace *workspace);

static void monitors_changed(XfwScreen *screen, XfwWindowBroadway *window);

static const struct {
    guint32 broadway_bit;
    XfwWindowState state_bit;
} state_converters[] = {
    { BROADWAY_TOPLEVEL_STATE_ACTIVE, XFW_WINDOW_STATE_ACTIVE },
    { BROADWAY_TOPLEVEL_STATE_MINIMIZED, XFW_WINDOW_STATE_MINIMIZED },
    { BROADWAY_TOPLEVEL_STATE_MAXIMIZED, XFW_WINDOW_STATE_MAXIMIZED },
    { BROADWAY_TOPLEVEL_STATE_FULLSCREEN, XFW_WINDOW_STATE_FULLSCREEN },
    { BROADWAY_TOPLEVEL_STATE_SKIP_PAGER, XFW_WINDOW_STATE_SKIP_PAGER },
    { BROADWAY_TOPLEVEL_STATE_SKIP_TASKBAR, XFW_WINDOW_STATE_SKIP_TASKLIST },
    { BROADWAY_TOPLEVEL_STATE_URGENT, XFW_WINDOW_STATE_URGENT },
};

static const struct {
    XfwWindowState state_bit;
    XfwWindowCapabilities capabilities_bit_if_present;
    XfwWindowCapabilities capabilities_bit_if_absent;
} capabilities_converters[] = {
    { XFW_WINDOW_STATE_MINIMIZED, XFW_WINDOW_CAPABILITIES_CAN_UNMINIMIZE, XFW_WINDOW_CAPABILITIES_CAN_MINIMIZE },
    { XFW_WINDOW_STATE_MAXIMIZED, XFW_WINDOW_CAPABILITIES_CAN_UNMAXIMIZE, XFW_WINDOW_CAPABILITIES_CAN_MAXIMIZE },
    { XFW_WINDOW_STATE_FULLSCREEN, XFW_WINDOW_CAPABILITIES_CAN_UNFULLSCREEN, XFW_WINDOW_CAPABILITIES_CAN_FULLSCREEN },
};


G_DEFINE_FINAL_TYPE(XfwWindowBroadway, xfw_window_broadway, XFW_TYPE_WINDOW)


static void
xfw_window_broadway_class_init(XfwWindowBroadwayClass *klass) {
    GObjectClass *gklass = G_OBJECT_CLASS(klass);
    XfwWindowClass *window_class = XFW_WINDOW_CLASS(klass);

    gklass->constructed = xfw_window_broadway_constructed;
    gklass->finalize = xfw_window_broadway_finalize;

    window_class->get_class_ids = xfw_window_broadway_get_class_ids;
    window_class->get_name = xfw_window_broadway_get_name;
    window_class->get_gicon = xfw_window_broadway_get_gicon;
    window_class->get_window_type = xfw_window_broadway_get_window_type;
    window_class->get_state = xfw_window_broadway_get_state;
    window_class->get_capabilities = xfw_window_broadway_get_capabilities;
    window_class->get_geometry = xfw_window_broadway_get_geometry;
    window_class->get_workspace = xfw_window_broadway_get_workspace;
    window_class->get_monitors = xfw_window_broadway_get_monitors;
    window_class->get_application = xfw_window_broadway_get_application;
    window_class->activate = xfw_window_broadway_activate;
    window_class->close = xfw_window_broadway_close;
    window_class->start_move = xfw_window_broadway_start_move;
    window_class->start_resize = xfw_window_broadway_start_resize;
    window_class->set_geometry = xfw_window_broadway_set_geometry;
    window_class->set_button_geometry = xfw_window_broadway_set_button_geometry;
    window_class->move_to_workspace = xfw_window_broadway_move_to_workspace;
    window_class->set_minimized = xfw_window_broadway_set_minimized;
    window_class->set_maximized = xfw_window_broadway_set_maximized;
    window_class->set_fullscreen = xfw_window_broadway_set_fullscreen;
    window_class->set_skip_pager = xfw_window_broadway_set_skip_pager;
    window_class->set_skip_tasklist = xfw_window_broadway_set_skip_tasklist;
    window_class->set_pinned = xfw_window_broadway_set_pinned;
    window_class->set_shaded = xfw_window_broadway_set_shaded;
    window_class->set_above = xfw_window_broadway_set_above;
    window_class->set_below = xfw_window_broadway_set_below;
    window_class->is_on_workspace = xfw_window_broadway_is_on_workspace;
    window_class->is_in_viewport = xfw_window_broadway_is_in_viewport;
}

static void
xfw_window_broadway_init(XfwWindowBroadway *window) {
    window->type = XFW_WINDOW_TYPE_NORMAL;
}

static void
xfw_window_broadway_constructed(GObject *obj) {
    XfwWindowBroadway *window = XFW_WINDOW_BROADWAY(obj);
    XfwScreen *screen = _xfw_window_get_screen(XFW_WINDOW(window));

    g_signal_connect(screen, "monitors-changed", G_CALLBACK(monitors_changed), window);

    G_OBJECT_CLASS(xfw_window_broadway_parent_class)->constructed(obj);
}

static void
xfw_window_broadway_finalize(GObject *obj) {
    XfwWindowBroadway *window = XFW_WINDOW_BROADWAY(obj);

    g_signal_handlers_disconnect_by_data(_xfw_window_get_screen(XFW_WINDOW(window)), window);

    g_free(window->app_id);
    g_free(window->class_name);
    g_free(window->name);
    g_free(window->host_id);
    g_list_free(window->monitors);
    if (window->app != NULL) {
        g_object_unref(window->app);
    }
    g_clear_object(&window->icon);

    G_OBJECT_CLASS(xfw_window_broadway_parent_class)->finalize(obj);
}

static XfwBroadwayConnection *
window_connection(XfwWindow *window, GError **error) {
    XfwScreen *screen = _xfw_window_get_screen(window);
    XfwBroadwayConnection *connection = _xfw_screen_broadway_get_connection(XFW_SCREEN_BROADWAY(screen));

    if (connection == NULL) {
        g_set_error_literal(error, XFW_ERROR, XFW_ERROR_INTERNAL, "The connection to broadwayd was lost");
    } else if (XFW_WINDOW_BROADWAY(window)->closed) {
        g_set_error_literal(error, XFW_ERROR, XFW_ERROR_INTERNAL, "This window has been closed");
        connection = NULL;
    }
    return connection;
}

static gboolean
window_action(XfwWindow *window, BroadwayToplevelAction action, gint32 x, gint32 y, gint32 width, gint32 height, GError **error) {
    XfwWindowBroadway *bwindow = XFW_WINDOW_BROADWAY(window);
    XfwBroadwayConnection *connection;
    GError *local_error = NULL;

    if (bwindow->host) {
#ifdef __EMSCRIPTEN__
        gint handled;
        switch (action) {
            case BROADWAY_TOPLEVEL_ACTION_ACTIVATE:
            case BROADWAY_TOPLEVEL_ACTION_CLOSE:
            case BROADWAY_TOPLEVEL_ACTION_MINIMIZE:
            case BROADWAY_TOPLEVEL_ACTION_UNMINIMIZE:
            case BROADWAY_TOPLEVEL_ACTION_MAXIMIZE:
            case BROADWAY_TOPLEVEL_ACTION_UNMAXIMIZE:
                break;
            default:
                g_set_error_literal(error, XFW_ERROR, XFW_ERROR_UNSUPPORTED, "This action is not available for a native shell HTML window");
                return FALSE;
        }
        if (bwindow->closed) {
            g_set_error_literal(error, XFW_ERROR, XFW_ERROR_INTERNAL, "This window has been closed");
            return FALSE;
        }
        handled = MAIN_THREAD_EM_ASM_INT({
            if (!Module.nativeShell) return 0;
            Module.nativeShell.action(UTF8ToString($0), $1, $2, $3, $4, $5);
            return 1;
        }, bwindow->host_id, action, x, y, width, height);
        if (!handled) {
            g_set_error_literal(error, XFW_ERROR, XFW_ERROR_INTERNAL, "The native shell bridge is unavailable");
        }
        return handled != 0;
#else
        g_set_error_literal(error, XFW_ERROR, XFW_ERROR_UNSUPPORTED, "Native shell windows require the wasm host bridge");
        return FALSE;
#endif
    }

    connection = window_connection(window, error);
    if (connection == NULL) {
        return FALSE;
    }
    if (!_xfw_broadway_connection_action(connection, bwindow->id, action, x, y, width, height, &local_error)) {
        g_set_error(error, XFW_ERROR, XFW_ERROR_INTERNAL, "Unable to send the request to broadwayd: %s", local_error->message);
        g_error_free(local_error);
        return FALSE;
    }
    return TRUE;
}

static gboolean
window_capability_action(XfwWindow *window,
                         XfwWindowCapabilities capability,
                         BroadwayToplevelAction action,
                         const gchar *unsupported_message,
                         GError **error) {
    if ((XFW_WINDOW_BROADWAY(window)->capabilities & capability) == 0) {
        g_set_error_literal(error, XFW_ERROR, XFW_ERROR_UNSUPPORTED, unsupported_message);
        return FALSE;
    }
    return window_action(window, action, 0, 0, 0, 0, error);
}

static const gchar *const *
xfw_window_broadway_get_class_ids(XfwWindow *window) {
    return XFW_WINDOW_BROADWAY(window)->class_ids;
}

static const gchar *
xfw_window_broadway_get_name(XfwWindow *window) {
    return XFW_WINDOW_BROADWAY(window)->name;
}

static GIcon *
xfw_window_broadway_get_gicon(XfwWindow *window) {
    XfwWindowBroadway *bwindow = XFW_WINDOW_BROADWAY(window);

    if (bwindow->icon != NULL) {
        return g_object_ref(bwindow->icon);
    } else {
        GIcon *gicon = bwindow->app != NULL
                           ? _xfw_application_broadway_get_gicon_no_fallback(XFW_APPLICATION_BROADWAY(bwindow->app))
                           : NULL;

        if (gicon != NULL) {
            return gicon;
        } else {
            return g_themed_icon_new_with_default_fallbacks(XFW_WINDOW_FALLBACK_ICON_NAME);
        }
    }
}

static XfwWindowType
xfw_window_broadway_get_window_type(XfwWindow *window) {
    return XFW_WINDOW_BROADWAY(window)->type;
}

static XfwWindowState
xfw_window_broadway_get_state(XfwWindow *window) {
    return XFW_WINDOW_BROADWAY(window)->state;
}

static XfwWindowCapabilities
xfw_window_broadway_get_capabilities(XfwWindow *window) {
    return XFW_WINDOW_BROADWAY(window)->capabilities;
}

static GdkRectangle *
xfw_window_broadway_get_geometry(XfwWindow *window) {
    return &XFW_WINDOW_BROADWAY(window)->geometry;
}

static XfwWorkspace *
xfw_window_broadway_get_workspace(XfwWindow *window) {
    XfwScreen *screen = _xfw_window_get_screen(window);
    return _xfw_screen_broadway_get_workspace(XFW_SCREEN_BROADWAY(screen));
}

static GList *
xfw_window_broadway_get_monitors(XfwWindow *window) {
    return XFW_WINDOW_BROADWAY(window)->monitors;
}

static XfwApplication *
xfw_window_broadway_get_application(XfwWindow *window) {
    return XFW_WINDOW_BROADWAY(window)->app;
}

/* broadwayd has one seat; activation unminimizes, raises and focuses */
static gboolean
xfw_window_broadway_activate(XfwWindow *window, XfwSeat *seat, guint64 event_timestamp, GError **error) {
    return window_action(window, BROADWAY_TOPLEVEL_ACTION_ACTIVATE, 0, 0, 0, 0, error);
}

/* the owning GDK client receives the delete event a browser close sends */
static gboolean
xfw_window_broadway_close(XfwWindow *window, guint64 event_timestamp, GError **error) {
    return window_action(window, BROADWAY_TOPLEVEL_ACTION_CLOSE, 0, 0, 0, 0, error);
}

/* An interactive move or resize needs a pointer grab that ends when the
 * button is released. broadwayd has none for one client to start on
 * another client's toplevel, so neither CAN_MOVE nor CAN_RESIZE is ever
 * advertised; xfw_window_set_geometry () moves and resizes instead. */
static gboolean
xfw_window_broadway_start_move(XfwWindow *window, GError **error) {
    g_set_error_literal(error, XFW_ERROR, XFW_ERROR_UNSUPPORTED,
                        "Interactive window moves are not supported on Broadway; use xfw_window_set_geometry()");
    return FALSE;
}

static gboolean
xfw_window_broadway_start_resize(XfwWindow *window, GError **error) {
    g_set_error_literal(error, XFW_ERROR, XFW_ERROR_UNSUPPORTED,
                        "Interactive window resizes are not supported on Broadway; use xfw_window_set_geometry()");
    return FALSE;
}

static gboolean
xfw_window_broadway_set_geometry(XfwWindow *window, const GdkRectangle *rect, GError **error) {
    XfwWindowBroadway *bwindow = XFW_WINDOW_BROADWAY(window);

    if ((bwindow->state & (XFW_WINDOW_STATE_MINIMIZED | XFW_WINDOW_STATE_FULLSCREEN)) != 0) {
        g_set_error_literal(error, XFW_ERROR, XFW_ERROR_UNSUPPORTED,
                            "A minimized or fullscreen window cannot be moved or resized");
        return FALSE;
    }
    if (rect->width <= 0 || rect->height <= 0) {
        g_set_error_literal(error, XFW_ERROR, XFW_ERROR_INTERNAL, "Window geometry needs a positive size");
        return FALSE;
    }
    return window_action(window, BROADWAY_TOPLEVEL_ACTION_MOVE_RESIZE,
                         rect->x, rect->y, rect->width, rect->height, error);
}

/* Tells an X11 window manager where a taskbar button is, for its minimize
 * animation. broadwayd draws no animations and has nowhere to store it. */
static gboolean
xfw_window_broadway_set_button_geometry(XfwWindow *window, GdkWindow *relative_to, const GdkRectangle *rect, GError **error) {
    g_set_error_literal(error, XFW_ERROR, XFW_ERROR_UNSUPPORTED,
                        "Taskbar button geometry is not supported on Broadway");
    return FALSE;
}

/* broadwayd has a single workspace, which holds every window */
static gboolean
xfw_window_broadway_move_to_workspace(XfwWindow *window, XfwWorkspace *workspace, GError **error) {
    if (workspace == xfw_window_broadway_get_workspace(window)) {
        return TRUE;
    }
    g_set_error_literal(error, XFW_ERROR, XFW_ERROR_UNSUPPORTED,
                        "Broadway has a single workspace; windows cannot change workspace");
    return FALSE;
}

static gboolean
xfw_window_broadway_set_minimized(XfwWindow *window, gboolean is_minimized, GError **error) {
    if (is_minimized) {
        return window_capability_action(window, XFW_WINDOW_CAPABILITIES_CAN_MINIMIZE, BROADWAY_TOPLEVEL_ACTION_MINIMIZE,
                                        "This window does not currently support being minimized", error);
    } else {
        return window_capability_action(window, XFW_WINDOW_CAPABILITIES_CAN_UNMINIMIZE, BROADWAY_TOPLEVEL_ACTION_UNMINIMIZE,
                                        "This window does not currently support being unminimized", error);
    }
}

static gboolean
xfw_window_broadway_set_maximized(XfwWindow *window, gboolean is_maximized, GError **error) {
    if (is_maximized) {
        return window_capability_action(window, XFW_WINDOW_CAPABILITIES_CAN_MAXIMIZE, BROADWAY_TOPLEVEL_ACTION_MAXIMIZE,
                                        "This window does not currently support being maximized", error);
    } else {
        return window_capability_action(window, XFW_WINDOW_CAPABILITIES_CAN_UNMAXIMIZE, BROADWAY_TOPLEVEL_ACTION_UNMAXIMIZE,
                                        "This window does not currently support being unmaximized", error);
    }
}

static gboolean
xfw_window_broadway_set_fullscreen(XfwWindow *window, gboolean is_fullscreen, GError **error) {
    if (is_fullscreen) {
        return window_capability_action(window, XFW_WINDOW_CAPABILITIES_CAN_FULLSCREEN, BROADWAY_TOPLEVEL_ACTION_FULLSCREEN,
                                        "This window does not currently support being set fullscreen", error);
    } else {
        return window_capability_action(window, XFW_WINDOW_CAPABILITIES_CAN_UNFULLSCREEN, BROADWAY_TOPLEVEL_ACTION_UNFULLSCREEN,
                                        "This window does not currently support being unset fullscreen", error);
    }
}

static gboolean
xfw_window_broadway_set_skip_pager(XfwWindow *window, gboolean is_skip_pager, GError **error) {
    return window_action(window, BROADWAY_TOPLEVEL_ACTION_SET_SKIP_PAGER, !!is_skip_pager, 0, 0, 0, error);
}

static gboolean
xfw_window_broadway_set_skip_tasklist(XfwWindow *window, gboolean is_skip_tasklist, GError **error) {
    return window_action(window, BROADWAY_TOPLEVEL_ACTION_SET_SKIP_TASKBAR, !!is_skip_tasklist, 0, 0, 0, error);
}

/* Pinned means "on every workspace"; with one workspace every window is,
 * and broadwayd has no flag to record it. */
static gboolean
xfw_window_broadway_set_pinned(XfwWindow *window, gboolean is_pinned, GError **error) {
    g_set_error_literal(error, XFW_ERROR, XFW_ERROR_UNSUPPORTED, "Window pinning is not supported on Broadway");
    return FALSE;
}

static gboolean
xfw_window_broadway_set_shaded(XfwWindow *window, gboolean is_shaded, GError **error) {
    g_set_error_literal(error, XFW_ERROR, XFW_ERROR_UNSUPPORTED, "Window shading is not supported on Broadway");
    return FALSE;
}

/* broadwayd keeps one stacking list without layers */
static gboolean
xfw_window_broadway_set_above(XfwWindow *window, gboolean is_above, GError **error) {
    g_set_error_literal(error, XFW_ERROR, XFW_ERROR_UNSUPPORTED,
                        "Placing windows above others is not supported on Broadway");
    return FALSE;
}

static gboolean
xfw_window_broadway_set_below(XfwWindow *window, gboolean is_below, GError **error) {
    g_set_error_literal(error, XFW_ERROR, XFW_ERROR_UNSUPPORTED,
                        "Placing windows below others is not supported on Broadway");
    return FALSE;
}

static gboolean
xfw_window_broadway_is_on_workspace(XfwWindow *window, XfwWorkspace *workspace) {
    return workspace != NULL && workspace == xfw_window_broadway_get_workspace(window);
}

/* the single workspace has no viewports beyond the browser page */
static gboolean
xfw_window_broadway_is_in_viewport(XfwWindow *window, XfwWorkspace *workspace) {
    return xfw_window_broadway_is_on_workspace(window, workspace)
           && XFW_WINDOW_BROADWAY(window)->monitors != NULL;
}

static XfwWindowType
window_type_from_hint(guint32 hint) {
    switch (hint) {
        case GDK_WINDOW_TYPE_HINT_DIALOG:
            return XFW_WINDOW_TYPE_DIALOG;
        case GDK_WINDOW_TYPE_HINT_MENU:
        case GDK_WINDOW_TYPE_HINT_DROPDOWN_MENU:
        case GDK_WINDOW_TYPE_HINT_POPUP_MENU:
        case GDK_WINDOW_TYPE_HINT_COMBO:
            return XFW_WINDOW_TYPE_MENU;
        case GDK_WINDOW_TYPE_HINT_TOOLBAR:
            return XFW_WINDOW_TYPE_TOOLBAR;
        case GDK_WINDOW_TYPE_HINT_SPLASHSCREEN:
            return XFW_WINDOW_TYPE_SPLASHSCREEN;
        case GDK_WINDOW_TYPE_HINT_UTILITY:
            return XFW_WINDOW_TYPE_UTILITY;
        case GDK_WINDOW_TYPE_HINT_DOCK:
            return XFW_WINDOW_TYPE_DOCK;
        case GDK_WINDOW_TYPE_HINT_DESKTOP:
            return XFW_WINDOW_TYPE_DESKTOP;
        default:
            return XFW_WINDOW_TYPE_NORMAL;
    }
}

/* the X11 backend gets these from libwnck, which keeps desktop, dock and
 * splash windows out of tasklists, and those plus toolbars and menus out of
 * pagers, whatever their skip hints say (wnck window.c update_state ());
 * xfce4-panel relies on it, its windows set only the DOCK type hint */
static XfwWindowState
window_state_from_broadway(guint32 broadway_state, XfwWindowType type) {
    XfwWindowState state = XFW_WINDOW_STATE_NONE;

    for (gsize i = 0; i < G_N_ELEMENTS(state_converters); ++i) {
        if ((broadway_state & state_converters[i].broadway_bit) != 0) {
            state |= state_converters[i].state_bit;
        }
    }
    switch (type) {
        case XFW_WINDOW_TYPE_DESKTOP:
        case XFW_WINDOW_TYPE_DOCK:
        case XFW_WINDOW_TYPE_SPLASHSCREEN:
            state |= XFW_WINDOW_STATE_SKIP_TASKLIST | XFW_WINDOW_STATE_SKIP_PAGER;
            break;
        case XFW_WINDOW_TYPE_TOOLBAR:
        case XFW_WINDOW_TYPE_MENU:
            state |= XFW_WINDOW_STATE_SKIP_PAGER;
            break;
        default:
            break;
    }
    return state;
}

static XfwWindowCapabilities
window_capabilities_from_state(XfwWindowState state) {
    XfwWindowCapabilities capabilities = XFW_WINDOW_CAPABILITIES_NONE;

    for (gsize i = 0; i < G_N_ELEMENTS(capabilities_converters); ++i) {
        if ((state & capabilities_converters[i].state_bit) != 0) {
            capabilities |= capabilities_converters[i].capabilities_bit_if_present;
        } else {
            capabilities |= capabilities_converters[i].capabilities_bit_if_absent;
        }
    }

    if ((state & XFW_WINDOW_STATE_MINIMIZED) != 0) {
        capabilities &= ~(XFW_WINDOW_CAPABILITIES_CAN_FULLSCREEN
                          | XFW_WINDOW_CAPABILITIES_CAN_MAXIMIZE);
    } else if ((state & XFW_WINDOW_STATE_FULLSCREEN) != 0) {
        capabilities &= ~XFW_WINDOW_CAPABILITIES_CAN_MAXIMIZE;
    }
    return capabilities;
}

static GList *
window_compute_monitors(XfwWindowBroadway *window) {
    XfwScreen *screen = _xfw_window_get_screen(XFW_WINDOW(window));
    GList *monitors = NULL;

    for (GList *l = xfw_screen_get_monitors(screen); l != NULL; l = l->next) {
        GdkRectangle geometry;

        xfw_monitor_get_logical_geometry(XFW_MONITOR(l->data), &geometry);
        if (gdk_rectangle_intersect(&geometry, &window->geometry, NULL)) {
            monitors = g_list_append(monitors, l->data);
        }
    }
    return monitors;
}

static gboolean
monitor_lists_equal(GList *a, GList *b) {
    for (; a != NULL && b != NULL; a = a->next, b = b->next) {
        if (a->data != b->data) {
            return FALSE;
        }
    }
    return a == NULL && b == NULL;
}

void
_xfw_window_broadway_update_monitors(XfwWindowBroadway *window) {
    GList *monitors = window_compute_monitors(window);

    if (monitor_lists_equal(monitors, window->monitors)) {
        g_list_free(monitors);
        return;
    }
    g_list_free(window->monitors);
    window->monitors = monitors;
    if (window->opened) {
        g_object_notify(G_OBJECT(window), "monitors");
    }
}

static void
monitors_changed(XfwScreen *screen, XfwWindowBroadway *window) {
    _xfw_window_broadway_update_monitors(window);
}

/* Applies a TOPLEVEL message; emits signals only once the window has been
 * announced with XfwScreen::window-opened. */
static void
window_apply(XfwWindowBroadway *window, const XfwBroadwayToplevelInfo *info) {
    gboolean notify = window->opened;
    const gchar *app_id = info->app_id != NULL && *info->app_id != '\0' ? info->app_id : NULL;
    const gchar *class_name = info->class_name != NULL && *info->class_name != '\0' ? info->class_name : NULL;
    gboolean app_changed, name_changed, type_changed, geometry_changed;
    XfwWindowType old_type = window->type;
    XfwWindowState old_state = window->state;
    XfwWindowState state_changed_mask;
    XfwWindowCapabilities capabilities, capabilities_changed_mask;

    window->client_id = info->client_id;
    window->pid = info->pid;
    window->broadway_state = info->state;
    window->transient_for = info->transient_for;
    window->type_hint = info->type_hint;

    /* GDK clients publish g_get_prgname () as the application id; an
     * unpatched client publishes nothing */
    if (app_id == NULL) {
        app_id = class_name != NULL ? class_name : "UnknownAppID";
    }
    app_changed = g_strcmp0(app_id, window->app_id) != 0 || g_strcmp0(class_name, window->class_name) != 0;
    if (app_changed) {
        gboolean new_app = g_strcmp0(app_id, window->app_id) != 0;

        g_free(window->app_id);
        window->app_id = g_strdup(app_id);
        g_free(window->class_name);
        window->class_name = g_strdup(class_name);
        window->class_ids[0] = window->app_id;
        window->class_ids[1] = window->class_name != NULL && g_strcmp0(window->class_name, window->app_id) != 0
                                   ? window->class_name
                                   : NULL;
        window->class_ids[2] = NULL;

        if (new_app) {
            _xfw_window_invalidate_icon(XFW_WINDOW(window));
            if (window->app != NULL) {
                g_object_unref(window->app);
            }
            window->app = XFW_APPLICATION(_xfw_application_broadway_get(window, window->app_id));
        }
    }

    name_changed = g_strcmp0(info->title, window->name) != 0;
    if (name_changed) {
        g_free(window->name);
        window->name = g_strdup(info->title);
    }

    window->type = window_type_from_hint(info->type_hint);
    type_changed = window->type != old_type;

    window->state = window_state_from_broadway(info->state, window->type);
    state_changed_mask = old_state ^ window->state;
    capabilities = window_capabilities_from_state(window->state);
    capabilities_changed_mask = capabilities ^ window->capabilities;
    window->capabilities = capabilities;

    geometry_changed = !gdk_rectangle_equal(&info->geometry, &window->geometry);
    window->geometry = info->geometry;

    if (!notify) {
        return;
    }

    if (app_changed) {
        g_object_notify(G_OBJECT(window), "application");
        g_signal_emit_by_name(window, "icon-changed");
        g_object_notify(G_OBJECT(window), "class-ids");
        g_signal_emit_by_name(window, "class-changed");
    }

    if (name_changed) {
        g_object_notify(G_OBJECT(window), "name");
        g_signal_emit_by_name(window, "name-changed");
    }

    if (type_changed) {
        g_object_notify(G_OBJECT(window), "type");
        g_signal_emit_by_name(window, "type-changed", old_type);
    }

    if (state_changed_mask != 0) {
        g_object_notify(G_OBJECT(window), "state");
        g_signal_emit_by_name(window, "state-changed", state_changed_mask, window->state);

        if ((state_changed_mask & XFW_WINDOW_STATE_ACTIVE) != 0) {
            XfwScreen *screen = _xfw_window_get_screen(XFW_WINDOW(window));

            if ((window->state & XFW_WINDOW_STATE_ACTIVE) != 0) {
                _xfw_screen_set_active_window(screen, XFW_WINDOW(window));
            } else if (xfw_screen_get_active_window(screen) == XFW_WINDOW(window)) {
                _xfw_screen_set_active_window(screen, NULL);
            }
        }
    }

    if (capabilities_changed_mask != 0) {
        g_object_notify(G_OBJECT(window), "capabilities");
        g_signal_emit_by_name(window, "capabilities-changed", capabilities_changed_mask, window->capabilities);
    }

    if (geometry_changed) {
        g_signal_emit_by_name(window, "geometry-changed");
        _xfw_window_broadway_update_monitors(window);
    }
}

XfwWindowBroadway *
_xfw_window_broadway_new(XfwScreen *screen, const XfwBroadwayToplevelInfo *info) {
    XfwWindowBroadway *window = g_object_new(XFW_TYPE_WINDOW_BROADWAY,
                                             "screen", screen,
                                             NULL);
    window->id = info->id;
    window_apply(window, info);
    window->monitors = window_compute_monitors(window);
    return window;
}

XfwWindowBroadway *
_xfw_window_broadway_new_host(XfwScreen *screen, const gchar *host_id, const XfwBroadwayToplevelInfo *info) {
    XfwWindowBroadway *window = _xfw_window_broadway_new(screen, info);

    window->host = TRUE;
    window->host_id = g_strdup(host_id);
    return window;
}

void
_xfw_window_broadway_update(XfwWindowBroadway *window, const XfwBroadwayToplevelInfo *info) {
    g_return_if_fail(XFW_IS_WINDOW_BROADWAY(window));
    g_return_if_fail(info->id == window->id);
    window_apply(window, info);
}

void
_xfw_window_broadway_mark_opened(XfwWindowBroadway *window) {
    window->opened = TRUE;
}

/* Active state also arrives in stacking messages, which name the focused
 * toplevel; keeps the state bit and XfwScreen:active-window in step. */
void
_xfw_window_broadway_set_active(XfwWindowBroadway *window, gboolean active) {
    XfwBroadwayToplevelInfo info;

    if (((window->broadway_state & BROADWAY_TOPLEVEL_STATE_ACTIVE) != 0) == !!active) {
        return;
    }

    memset(&info, 0, sizeof(info));
    info.id = window->id;
    info.client_id = window->client_id;
    info.pid = window->pid;
    info.state = active ? window->broadway_state | BROADWAY_TOPLEVEL_STATE_ACTIVE
                        : window->broadway_state & ~BROADWAY_TOPLEVEL_STATE_ACTIVE;
    info.type_hint = window->type_hint;
    info.transient_for = window->transient_for;
    info.geometry = window->geometry;
    info.title = window->name;
    info.app_id = window->app_id;
    info.class_name = window->class_name;
    window_apply(window, &info);
}

void
_xfw_window_broadway_set_icon(XfwWindowBroadway *window, guint32 width, guint32 height, const guint8 *rgba) {
    g_clear_object(&window->icon);
    if (width > 0 && height > 0 && rgba != NULL) {
        GBytes *bytes = g_bytes_new(rgba, (gsize)width * height * 4);
        window->icon = G_ICON(gdk_pixbuf_new_from_bytes(bytes, GDK_COLORSPACE_RGB, TRUE, 8, width, height, width * 4));
        g_bytes_unref(bytes);
    }

    _xfw_window_invalidate_icon(XFW_WINDOW(window));
    if (window->opened) {
        g_object_notify(G_OBJECT(window), "gicon");
        g_signal_emit_by_name(window, "icon-changed");
    }
}

void
_xfw_window_broadway_closed(XfwWindowBroadway *window) {
    if (!window->closed) {
        window->closed = TRUE;
        g_signal_emit_by_name(window, "closed");
    }
}

guint32
_xfw_window_broadway_get_id(XfwWindowBroadway *window) {
    return window->id;
}

const gchar *
_xfw_window_broadway_get_host_id(XfwWindowBroadway *window) {
    return window->host_id;
}

guint32
_xfw_window_broadway_get_client_id(XfwWindowBroadway *window) {
    return window->client_id;
}

gint
_xfw_window_broadway_get_pid(XfwWindowBroadway *window) {
    return (gint)window->pid;
}
