/*
 * libxfce4windowing Broadway backend: the manager connection to broadwayd.
 *
 * An XfwScreen on a Broadway display opens its own client connection to
 * the same broadwayd as GDK, sends WATCH_TOPLEVELS and then receives every
 * toplevel of every client (see broadway-toplevel-protocol.h). The
 * connection is a plain byte stream, so the manager may live in a different
 * process or wasm module than the windows it lists.
 *
 * Copyright (c) 2026 vibeOS contributors.
 *
 * This library is free software; you can redistribute it and/or
 * modify it under the terms of the GNU Lesser General Public
 * License as published by the Free Software Foundation; either
 * version 2.1 of the License, or (at your option) any later version.
 */

#ifndef __XFW_BROADWAY_CONNECTION_H__
#define __XFW_BROADWAY_CONNECTION_H__

#include <gdk/gdk.h>

#include "broadway-toplevel-protocol.h"

G_BEGIN_DECLS

typedef struct _XfwBroadwayConnection XfwBroadwayConnection;

typedef struct {
    guint32 id;
    guint32 client_id;
    guint32 pid;
    guint32 state;  /* BroadwayToplevelState */
    guint32 type_hint;  /* GdkWindowTypeHint */
    guint32 transient_for;
    GdkRectangle geometry;
    const gchar *title;
    const gchar *app_id;
    const gchar *class_name;
} XfwBroadwayToplevelInfo;

typedef struct {
    void (*toplevel)(gpointer data, const XfwBroadwayToplevelInfo *info);
    void (*icon)(gpointer data, guint32 id, guint32 width, guint32 height, const guint8 *rgba);
    void (*removed)(gpointer data, guint32 id);
    void (*stacking)(gpointer data, guint32 active_id, guint32 screen_width, guint32 screen_height, guint32 n_ids, const guint32 *ids);
    void (*lost)(gpointer data, const GError *error);
} XfwBroadwayConnectionHandlers;

XfwBroadwayConnection *_xfw_broadway_connection_new(const XfwBroadwayConnectionHandlers *handlers,
                                                    gpointer data,
                                                    GError **error);
gboolean _xfw_broadway_connection_watch(XfwBroadwayConnection *connection,
                                        GdkDisplay *display,
                                        GError **error);
gboolean _xfw_broadway_connection_action(XfwBroadwayConnection *connection,
                                         guint32 id,
                                         BroadwayToplevelAction action,
                                         gint32 x,
                                         gint32 y,
                                         gint32 width,
                                         gint32 height,
                                         GError **error);
const gchar *_xfw_broadway_connection_get_display_name(XfwBroadwayConnection *connection);
void _xfw_broadway_connection_free(XfwBroadwayConnection *connection);

G_END_DECLS

#endif /* __XFW_BROADWAY_CONNECTION_H__ */
