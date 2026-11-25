/*
 * libxfce4windowing Broadway backend: monitors.
 *
 * A Broadway display has one monitor, the browser page: GDK's
 * GdkBroadwayMonitor, whose size broadwayd updates whenever the page is
 * resized (BROADWAY_EVENT_SCREEN_SIZE_CHANGED). The XfwMonitor list is
 * rebuilt from the GdkDisplay's monitors, keeping XfwMonitor objects
 * across changes the way xfw-monitor-x11.c keeps them across XRandR
 * updates. The connector names ("Broadway-0") are made up here: GTK 3 has
 * no connector for Broadway monitors, and xfw_monitor_get_gdk_monitor ()
 * then falls back to the display's only GdkMonitor. The work area is the
 * monitor minus the edges the panels reserve (_xfw_screen_broadway_get_workarea
 * () in xfw-screen-broadway.c): xfdesktop lays out its icons in it.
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

#include "xfw-monitor-broadway.h"
#include "xfw-monitor-private.h"
#include "xfw-screen-broadway.h"
#include "xfw-screen-private.h"

struct _XfwMonitorBroadway {
    XfwMonitor parent;
};

G_DEFINE_FINAL_TYPE(XfwMonitorBroadway, xfw_monitor_broadway, XFW_TYPE_MONITOR)

static void
xfw_monitor_broadway_class_init(XfwMonitorBroadwayClass *klass) {}

static void
xfw_monitor_broadway_init(XfwMonitorBroadway *monitor) {}

static XfwMonitorSubpixel
subpixel_from_gdk(GdkSubpixelLayout layout) {
    switch (layout) {
        case GDK_SUBPIXEL_LAYOUT_NONE:
            return XFW_MONITOR_SUBPIXEL_NONE;
        case GDK_SUBPIXEL_LAYOUT_HORIZONTAL_RGB:
            return XFW_MONITOR_SUBPIXEL_HRGB;
        case GDK_SUBPIXEL_LAYOUT_HORIZONTAL_BGR:
            return XFW_MONITOR_SUBPIXEL_HBGR;
        case GDK_SUBPIXEL_LAYOUT_VERTICAL_RGB:
            return XFW_MONITOR_SUBPIXEL_VRGB;
        case GDK_SUBPIXEL_LAYOUT_VERTICAL_BGR:
            return XFW_MONITOR_SUBPIXEL_VBGR;
        case GDK_SUBPIXEL_LAYOUT_UNKNOWN:
        default:
            return XFW_MONITOR_SUBPIXEL_UNKNOWN;
    }
}

static XfwMonitor *
steal_monitor_by_connector(GList **monitors, const gchar *connector) {
    for (GList *l = *monitors; l != NULL; l = l->next) {
        XfwMonitor *monitor = XFW_MONITOR(l->data);
        if (g_strcmp0(connector, xfw_monitor_get_connector(monitor)) == 0) {
            *monitors = g_list_delete_link(*monitors, l);
            return monitor;
        }
    }
    return NULL;
}

static void
monitor_update(XfwScreen *screen, XfwMonitor *monitor, GdkMonitor *gdkmonitor, gint index) {
    gint scale = MAX(1, gdk_monitor_get_scale_factor(gdkmonitor));
    const gchar *make = gdk_monitor_get_manufacturer(gdkmonitor);
    const gchar *model = gdk_monitor_get_model(gdkmonitor);
    GdkRectangle logical, physical, workarea;
    gchar *description;

    _xfw_monitor_set_make(monitor, make);
    _xfw_monitor_set_model(monitor, model);
    _xfw_monitor_set_refresh(monitor, gdk_monitor_get_refresh_rate(gdkmonitor));
    _xfw_monitor_set_scale(monitor, scale);
    _xfw_monitor_set_fractional_scale(monitor, scale);
    _xfw_monitor_set_physical_size(monitor,
                                   MAX(0, gdk_monitor_get_width_mm(gdkmonitor)),
                                   MAX(0, gdk_monitor_get_height_mm(gdkmonitor)));
    _xfw_monitor_set_subpixel(monitor, subpixel_from_gdk(gdk_monitor_get_subpixel_layout(gdkmonitor)));
    _xfw_monitor_set_transform(monitor, XFW_MONITOR_TRANSFORM_NORMAL);

    gdk_monitor_get_geometry(gdkmonitor, &logical);
    physical = logical;
    physical.x *= scale;
    physical.y *= scale;
    physical.width *= scale;
    physical.height *= scale;
    _xfw_monitor_set_logical_geometry(monitor, &logical);
    _xfw_monitor_set_physical_geometry(monitor, &physical);
    /* GDK's work area is the whole page: broadwayd knows no struts */
    _xfw_screen_broadway_get_workarea(XFW_SCREEN_BROADWAY(screen), &logical, &workarea);
    _xfw_monitor_set_workarea(monitor, &workarea);

    gchar *identifier = _xfw_monitor_build_identifier(make, model, NULL, xfw_monitor_get_connector(monitor));
    _xfw_monitor_set_identifier(monitor, identifier);
    g_free(identifier);

    description = g_strdup_printf("Broadway browser page %d (%dx%d)", index, logical.width, logical.height);
    _xfw_monitor_set_description(monitor, description);
    g_free(description);
}

void
_xfw_monitor_broadway_refresh(XfwScreen *screen, GdkDisplay *display) {
    GList *previous_monitors = _xfw_screen_steal_monitors(screen);
    GList *monitors = NULL;
    GList *new_monitors = NULL;
    XfwMonitor *primary = NULL;
    gint n_monitors = gdk_display_get_n_monitors(display);

    for (gint i = 0; i < n_monitors; ++i) {
        GdkMonitor *gdkmonitor = gdk_display_get_monitor(display, i);
        gchar *connector = g_strdup_printf("Broadway-%d", i);
        XfwMonitor *monitor = steal_monitor_by_connector(&previous_monitors, connector);

        if (monitor == NULL) {
            monitor = g_object_new(XFW_TYPE_MONITOR_BROADWAY, NULL);
            _xfw_monitor_set_connector(monitor, connector);
            new_monitors = g_list_prepend(new_monitors, monitor);
        }
        g_free(connector);

        monitor_update(screen, monitor, gdkmonitor, i);
        if (primary == NULL && gdk_monitor_is_primary(gdkmonitor)) {
            primary = monitor;
        }
        monitors = g_list_prepend(monitors, monitor);
    }
    monitors = g_list_reverse(monitors);
    new_monitors = g_list_reverse(new_monitors);

    if (primary == NULL) {
        primary = _xfw_monitor_guess_primary_monitor(monitors);
    }
    for (GList *l = monitors; l != NULL; l = l->next) {
        _xfw_monitor_set_is_primary(XFW_MONITOR(l->data), l->data == primary);
    }

    _xfw_screen_set_monitors(screen, monitors, new_monitors, previous_monitors);

    g_list_free(new_monitors);
    g_list_free_full(previous_monitors, g_object_unref);
}
