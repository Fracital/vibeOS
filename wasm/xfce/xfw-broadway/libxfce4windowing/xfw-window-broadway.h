/*
 * libxfce4windowing Broadway backend: toplevel windows.
 *
 * Copyright (c) 2026 vibeOS contributors.
 *
 * This library is free software; you can redistribute it and/or
 * modify it under the terms of the GNU Lesser General Public
 * License as published by the Free Software Foundation; either
 * version 2.1 of the License, or (at your option) any later version.
 */

#ifndef __XFW_WINDOW_BROADWAY_H__
#define __XFW_WINDOW_BROADWAY_H__

#if !defined(__LIBXFCE4WINDOWING_H_INSIDE__) && !defined(LIBXFCE4WINDOWING_COMPILATION)
#error "Only libxfce4windowing.h can be included directly"
#endif

#include "xfw-broadway-connection.h"
#include "xfw-window-private.h"

G_BEGIN_DECLS

#define XFW_TYPE_WINDOW_BROADWAY (xfw_window_broadway_get_type())
G_DECLARE_FINAL_TYPE(XfwWindowBroadway, xfw_window_broadway, XFW, WINDOW_BROADWAY, XfwWindow)

XfwWindowBroadway *_xfw_window_broadway_new(XfwScreen *screen, const XfwBroadwayToplevelInfo *info);
XfwWindowBroadway *_xfw_window_broadway_new_host(XfwScreen *screen, const gchar *host_id, const XfwBroadwayToplevelInfo *info);
void _xfw_window_broadway_update(XfwWindowBroadway *window, const XfwBroadwayToplevelInfo *info);
void _xfw_window_broadway_set_icon(XfwWindowBroadway *window, guint32 width, guint32 height, const guint8 *rgba);
void _xfw_window_broadway_set_active(XfwWindowBroadway *window, gboolean active);
void _xfw_window_broadway_update_monitors(XfwWindowBroadway *window);
void _xfw_window_broadway_mark_opened(XfwWindowBroadway *window);
void _xfw_window_broadway_closed(XfwWindowBroadway *window);
guint32 _xfw_window_broadway_get_id(XfwWindowBroadway *window);
const gchar *_xfw_window_broadway_get_host_id(XfwWindowBroadway *window);
guint32 _xfw_window_broadway_get_client_id(XfwWindowBroadway *window);
gint _xfw_window_broadway_get_pid(XfwWindowBroadway *window);

G_END_DECLS

#endif /* __XFW_WINDOW_BROADWAY_H__ */
