/*
 * libxfce4windowing Broadway backend: the seat.
 *
 * Copyright (c) 2026 vibeOS contributors.
 *
 * This library is free software; you can redistribute it and/or
 * modify it under the terms of the GNU Lesser General Public
 * License as published by the Free Software Foundation; either
 * version 2.1 of the License, or (at your option) any later version.
 */

#ifndef __XFW_SEAT_BROADWAY_H__
#define __XFW_SEAT_BROADWAY_H__

#include <gdk/gdk.h>

#include "xfw-seat-private.h"

G_BEGIN_DECLS

#define XFW_TYPE_SEAT_BROADWAY (xfw_seat_broadway_get_type())
G_DECLARE_FINAL_TYPE(XfwSeatBroadway, xfw_seat_broadway, XFW, SEAT_BROADWAY, XfwSeat)

XfwSeatBroadway *_xfw_seat_broadway_new(GdkSeat *gdk_seat);
GdkSeat *_xfw_seat_broadway_get_gdk_seat(XfwSeatBroadway *seat);

G_END_DECLS

#endif /* __XFW_SEAT_BROADWAY_H__ */
