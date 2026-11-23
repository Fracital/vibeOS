/*
 * libxfce4windowing Broadway backend: monitors.
 *
 * Copyright (c) 2026 vibeOS contributors.
 *
 * This library is free software; you can redistribute it and/or
 * modify it under the terms of the GNU Lesser General Public
 * License as published by the Free Software Foundation; either
 * version 2.1 of the License, or (at your option) any later version.
 */

#ifndef __XFW_MONITOR_BROADWAY_H__
#define __XFW_MONITOR_BROADWAY_H__

#if !defined(__LIBXFCE4WINDOWING_H_INSIDE__) && !defined(LIBXFCE4WINDOWING_COMPILATION)
#error "Only libxfce4windowing.h can be included directly"
#endif

#include "xfw-monitor-private.h"
#include "xfw-screen.h"

G_BEGIN_DECLS

#define XFW_TYPE_MONITOR_BROADWAY (xfw_monitor_broadway_get_type())
G_DECLARE_FINAL_TYPE(XfwMonitorBroadway, xfw_monitor_broadway, XFW, MONITOR_BROADWAY, XfwMonitor)

void _xfw_monitor_broadway_refresh(XfwScreen *screen, GdkDisplay *display);

G_END_DECLS

#endif /* __XFW_MONITOR_BROADWAY_H__ */
