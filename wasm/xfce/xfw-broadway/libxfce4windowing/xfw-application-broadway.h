/*
 * libxfce4windowing Broadway backend: applications.
 *
 * Copyright (c) 2026 vibeOS contributors.
 *
 * This library is free software; you can redistribute it and/or
 * modify it under the terms of the GNU Lesser General Public
 * License as published by the Free Software Foundation; either
 * version 2.1 of the License, or (at your option) any later version.
 */

#ifndef __XFW_APPLICATION_BROADWAY_H__
#define __XFW_APPLICATION_BROADWAY_H__

#if !defined(__LIBXFCE4WINDOWING_H_INSIDE__) && !defined(LIBXFCE4WINDOWING_COMPILATION)
#error "Only libxfce4windowing.h can be included directly"
#endif

#include "xfw-application-private.h"
#include "xfw-window-broadway.h"

G_BEGIN_DECLS

#define XFW_TYPE_APPLICATION_BROADWAY (xfw_application_broadway_get_type())
G_DECLARE_FINAL_TYPE(XfwApplicationBroadway, xfw_application_broadway, XFW, APPLICATION_BROADWAY, XfwApplication)

XfwApplicationBroadway *_xfw_application_broadway_get(XfwWindowBroadway *window, const gchar *app_id);
GIcon *_xfw_application_broadway_get_gicon_no_fallback(XfwApplicationBroadway *app);

G_END_DECLS

#endif /* __XFW_APPLICATION_BROADWAY_H__ */
