/*
 * libxfce4windowing Broadway backend: the screen.
 *
 * Copyright (c) 2026 vibeOS contributors.
 *
 * This library is free software; you can redistribute it and/or
 * modify it under the terms of the GNU Lesser General Public
 * License as published by the Free Software Foundation; either
 * version 2.1 of the License, or (at your option) any later version.
 */

#ifndef __XFW_SCREEN_BROADWAY_H__
#define __XFW_SCREEN_BROADWAY_H__

#if !defined(__LIBXFCE4WINDOWING_H_INSIDE__) && !defined(LIBXFCE4WINDOWING_COMPILATION)
#error "Only libxfce4windowing.h can be included directly"
#endif

#include "xfw-broadway-connection.h"
#include "xfw-screen-private.h"
#include "xfw-workspace.h"

G_BEGIN_DECLS

#define XFW_TYPE_SCREEN_BROADWAY (xfw_screen_broadway_get_type())
G_DECLARE_FINAL_TYPE(XfwScreenBroadway, xfw_screen_broadway, XFW, SCREEN_BROADWAY, XfwScreen)

/* NULL once the connection to broadwayd is lost */
XfwBroadwayConnection *_xfw_screen_broadway_get_connection(XfwScreenBroadway *screen);
XfwWorkspace *_xfw_screen_broadway_get_workspace(XfwScreenBroadway *screen);
/* GEOMETRY minus the edges the panels reserve */
void _xfw_screen_broadway_get_workarea(XfwScreenBroadway *screen, const GdkRectangle *geometry, GdkRectangle *workarea);

G_END_DECLS

#endif /* __XFW_SCREEN_BROADWAY_H__ */
