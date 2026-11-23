/*
 * libxfce4windowing Broadway backend: applications.
 *
 * Adapted from xfw-application-wayland.c (Copyright (c) 2022 Gaël
 * Bonithon): applications are keyed by the application id each GDK client
 * publishes (g_get_prgname ()), named and iconified from the matching
 * desktop file. Unlike Wayland, broadwayd tells which client connection
 * and process own each toplevel, so application instances are real: one
 * per broadwayd client connection.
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

#include <gtk/gtk.h>

#include "libxfce4windowing-private.h"
#include "xfw-application-broadway.h"
#include "xfw-application-private.h"

enum {
    PROP_0,
    PROP_APP_ID,
};

struct _XfwApplicationBroadway {
    XfwApplication parent;

    gchar *app_id;
    gchar *name;
    gchar *icon_name;
    GList *windows;
    GHashTable *instances;  /* client id -> XfwApplicationInstance */
    GList *instance_list;
};

static GHashTable *app_ids = NULL;

static void xfw_application_broadway_constructed(GObject *obj);
static void xfw_application_broadway_set_property(GObject *obj, guint prop_id, const GValue *value, GParamSpec *pspec);
static void xfw_application_broadway_get_property(GObject *obj, guint prop_id, GValue *value, GParamSpec *pspec);
static void xfw_application_broadway_finalize(GObject *obj);
static const gchar *xfw_application_broadway_get_class_id(XfwApplication *app);
static const gchar *xfw_application_broadway_get_name(XfwApplication *app);
static GIcon *xfw_application_broadway_get_gicon(XfwApplication *app);
static GList *xfw_application_broadway_get_windows(XfwApplication *app);
static GList *xfw_application_broadway_get_instances(XfwApplication *app);
static XfwApplicationInstance *xfw_application_broadway_get_instance(XfwApplication *app, XfwWindow *window);

static void toggle_notify(gpointer app, GObject *window, gboolean is_last_ref);


G_DEFINE_FINAL_TYPE(XfwApplicationBroadway, xfw_application_broadway, XFW_TYPE_APPLICATION)


static void
xfw_application_broadway_class_init(XfwApplicationBroadwayClass *klass) {
    GObjectClass *gklass = G_OBJECT_CLASS(klass);
    XfwApplicationClass *app_class = XFW_APPLICATION_CLASS(klass);

    gklass->constructed = xfw_application_broadway_constructed;
    gklass->set_property = xfw_application_broadway_set_property;
    gklass->get_property = xfw_application_broadway_get_property;
    gklass->finalize = xfw_application_broadway_finalize;

    app_class->get_class_id = xfw_application_broadway_get_class_id;
    app_class->get_name = xfw_application_broadway_get_name;
    app_class->get_gicon = xfw_application_broadway_get_gicon;
    app_class->get_windows = xfw_application_broadway_get_windows;
    app_class->get_instances = xfw_application_broadway_get_instances;
    app_class->get_instance = xfw_application_broadway_get_instance;

    g_object_class_install_property(gklass,
                                    PROP_APP_ID,
                                    g_param_spec_string("app-id",
                                                        "app-id",
                                                        "app-id",
                                                        NULL,
                                                        G_PARAM_READWRITE | G_PARAM_CONSTRUCT_ONLY | G_PARAM_STATIC_STRINGS));
}

static void
xfw_application_broadway_init(XfwApplicationBroadway *app) {
    app->instances = g_hash_table_new_full(g_direct_hash, g_direct_equal, NULL, _xfw_application_instance_free);
}

static void
xfw_application_broadway_constructed(GObject *obj) {
    XfwApplicationBroadway *app = XFW_APPLICATION_BROADWAY(obj);
    GDesktopAppInfo *app_info;

    g_hash_table_insert(app_ids, app->app_id, obj);

    app_info = _xfw_g_desktop_app_info_get(app->app_id);
    if (app_info != NULL) {
        gchar *name = g_desktop_app_info_get_string(app_info, G_KEY_FILE_DESKTOP_KEY_NAME);
        gchar *icon_name = g_desktop_app_info_get_string(app_info, G_KEY_FILE_DESKTOP_KEY_ICON);
        if (name != NULL) {
            app->name = name;
            g_object_notify(obj, "name");
        }
        if (icon_name != NULL) {
            app->icon_name = icon_name;
            g_signal_emit_by_name(obj, "icon-changed");
        }
        g_object_unref(app_info);
    }
    if (app->name == NULL) {
        app->name = g_strdup_printf("%c%s", g_unichar_totitle(*app->app_id), app->app_id + 1);
        g_object_notify(obj, "name");
    }

    G_OBJECT_CLASS(xfw_application_broadway_parent_class)->constructed(obj);
}

static void
xfw_application_broadway_set_property(GObject *obj, guint prop_id, const GValue *value, GParamSpec *pspec) {
    XfwApplicationBroadway *app = XFW_APPLICATION_BROADWAY(obj);

    switch (prop_id) {
        case PROP_APP_ID:
            app->app_id = g_value_dup_string(value);
            break;

        default:
            G_OBJECT_WARN_INVALID_PROPERTY_ID(obj, prop_id, pspec);
            break;
    }
}

static void
xfw_application_broadway_get_property(GObject *obj, guint prop_id, GValue *value, GParamSpec *pspec) {
    XfwApplicationBroadway *app = XFW_APPLICATION_BROADWAY(obj);

    switch (prop_id) {
        case PROP_APP_ID:
            g_value_set_string(value, app->app_id);
            break;

        default:
            G_OBJECT_WARN_INVALID_PROPERTY_ID(obj, prop_id, pspec);
            break;
    }
}

static void
xfw_application_broadway_finalize(GObject *obj) {
    XfwApplicationBroadway *app = XFW_APPLICATION_BROADWAY(obj);

    g_hash_table_remove(app_ids, app->app_id);
    if (g_hash_table_size(app_ids) == 0) {
        g_clear_pointer(&app_ids, g_hash_table_destroy);
    }

    g_free(app->app_id);
    g_free(app->name);
    g_free(app->icon_name);
    g_list_free(app->windows);
    g_list_free(app->instance_list);
    g_hash_table_destroy(app->instances);

    G_OBJECT_CLASS(xfw_application_broadway_parent_class)->finalize(obj);
}

static const gchar *
xfw_application_broadway_get_class_id(XfwApplication *app) {
    return XFW_APPLICATION_BROADWAY(app)->app_id;
}

static const gchar *
xfw_application_broadway_get_name(XfwApplication *app) {
    return XFW_APPLICATION_BROADWAY(app)->name;
}

static GIcon *
xfw_application_broadway_get_gicon(XfwApplication *app) {
    GIcon *gicon = _xfw_application_broadway_get_gicon_no_fallback(XFW_APPLICATION_BROADWAY(app));

    if (gicon != NULL) {
        return gicon;
    } else {
        return g_themed_icon_new_with_default_fallbacks(XFW_APPLICATION_FALLBACK_ICON_NAME);
    }
}

static GList *
xfw_application_broadway_get_windows(XfwApplication *app) {
    return XFW_APPLICATION_BROADWAY(app)->windows;
}

static GList *
xfw_application_broadway_get_instances(XfwApplication *app) {
    return XFW_APPLICATION_BROADWAY(app)->instance_list;
}

static XfwApplicationInstance *
xfw_application_broadway_get_instance(XfwApplication *app, XfwWindow *window) {
    g_return_val_if_fail(XFW_IS_WINDOW_BROADWAY(window), NULL);
    return g_hash_table_lookup(XFW_APPLICATION_BROADWAY(app)->instances,
                               GUINT_TO_POINTER(_xfw_window_broadway_get_client_id(XFW_WINDOW_BROADWAY(window))));
}

static void
instance_add_window(XfwApplicationBroadway *app, XfwWindowBroadway *window) {
    guint32 client_id = _xfw_window_broadway_get_client_id(window);
    XfwApplicationInstance *instance = g_hash_table_lookup(app->instances, GUINT_TO_POINTER(client_id));

    if (instance == NULL) {
        instance = g_new0(XfwApplicationInstance, 1);
        instance->pid = _xfw_window_broadway_get_pid(window);
        instance->name = g_strdup(app->app_id);
        g_hash_table_insert(app->instances, GUINT_TO_POINTER(client_id), instance);
        app->instance_list = g_list_prepend(app->instance_list, instance);
        instance->windows = g_list_prepend(instance->windows, window);
        g_object_notify(G_OBJECT(app), "instances");
    } else {
        instance->windows = g_list_prepend(instance->windows, window);
    }
}

static void
instance_remove_window(XfwApplicationBroadway *app, XfwWindowBroadway *window) {
    guint32 client_id = _xfw_window_broadway_get_client_id(window);
    XfwApplicationInstance *instance = g_hash_table_lookup(app->instances, GUINT_TO_POINTER(client_id));

    if (instance != NULL) {
        instance->windows = g_list_remove(instance->windows, window);
        if (instance->windows == NULL) {
            app->instance_list = g_list_remove(app->instance_list, instance);
            g_hash_table_remove(app->instances, GUINT_TO_POINTER(client_id));
            g_object_notify(G_OBJECT(app), "instances");
        }
    }
}

static void
window_removed(XfwApplicationBroadway *app, XfwWindowBroadway *window) {
    g_signal_handlers_disconnect_by_data(window, app);
    app->windows = g_list_remove(app->windows, window);
    instance_remove_window(app, window);
    g_object_notify(G_OBJECT(app), "windows");
}

static void
window_closed(XfwWindowBroadway *window, XfwApplicationBroadway *app) {
    window_removed(app, window);
}

static void
window_application_changed(XfwWindowBroadway *window, GParamSpec *pspec, XfwApplicationBroadway *app) {
    if (XFW_APPLICATION(app) != xfw_window_get_application(XFW_WINDOW(window))) {
        window_removed(app, window);
    }
}

static void
weak_notify(gpointer window, GObject *app) {
    g_signal_handlers_disconnect_by_data(window, app);
    g_object_remove_toggle_ref(window, toggle_notify, app);
}

static void
toggle_notify(gpointer app, GObject *window, gboolean is_last_ref) {
    g_object_weak_unref(app, weak_notify, window);
    g_object_remove_toggle_ref(window, toggle_notify, app);
}

XfwApplicationBroadway *
_xfw_application_broadway_get(XfwWindowBroadway *window, const gchar *app_id) {
    XfwApplicationBroadway *app = NULL;

    g_return_val_if_fail(app_id != NULL && *app_id != '\0', NULL);

    if (app_ids == NULL) {
        app_ids = g_hash_table_new(g_str_hash, g_str_equal);
    } else {
        app = g_hash_table_lookup(app_ids, app_id);
    }

    if (app == NULL) {
        app = g_object_new(XFW_TYPE_APPLICATION_BROADWAY,
                           "app-id", app_id,
                           NULL);
    } else {
        g_object_ref(app);
    }

    // avoid reference cycle
    g_object_add_toggle_ref(G_OBJECT(window), toggle_notify, app);
    g_object_weak_ref(G_OBJECT(app), weak_notify, window);

    app->windows = g_list_prepend(app->windows, window);
    instance_add_window(app, window);
    g_signal_connect(window, "closed", G_CALLBACK(window_closed), app);
    g_signal_connect(window, "notify::application", G_CALLBACK(window_application_changed), app);
    g_object_notify(G_OBJECT(app), "windows");

    return app;
}

GIcon *
_xfw_application_broadway_get_gicon_no_fallback(XfwApplicationBroadway *app) {
    return _xfw_g_icon_new(app->icon_name);
}
