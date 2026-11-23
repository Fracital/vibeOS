/*
 * libxfce4windowing Broadway backend: the seat.
 *
 * broadwayd has one pointer and one keyboard, the browser's, which GDK
 * exposes as the display's default GdkSeat. The XfwSeat wraps it under the
 * name "broadway" (Broadway has no seat names; Wayland compositors
 * conventionally call theirs "seat0").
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

#include "xfw-seat-broadway.h"

struct _XfwSeatBroadway {
    XfwSeat parent;
    GdkSeat *gdk_seat;
};

static void xfw_seat_broadway_finalize(GObject *object);

G_DEFINE_FINAL_TYPE(XfwSeatBroadway, xfw_seat_broadway, XFW_TYPE_SEAT)

static void
xfw_seat_broadway_class_init(XfwSeatBroadwayClass *klass) {
    GObjectClass *gobject_class = G_OBJECT_CLASS(klass);
    gobject_class->finalize = xfw_seat_broadway_finalize;
}

static void
xfw_seat_broadway_init(XfwSeatBroadway *seat) {}

static void
xfw_seat_broadway_finalize(GObject *object) {
    XfwSeatBroadway *seat = XFW_SEAT_BROADWAY(object);
    g_clear_object(&seat->gdk_seat);
    G_OBJECT_CLASS(xfw_seat_broadway_parent_class)->finalize(object);
}

XfwSeatBroadway *
_xfw_seat_broadway_new(GdkSeat *gdk_seat) {
    XfwSeatBroadway *seat = g_object_new(XFW_TYPE_SEAT_BROADWAY, NULL);
    seat->gdk_seat = gdk_seat != NULL ? g_object_ref(gdk_seat) : NULL;
    _xfw_seat_set_name(XFW_SEAT(seat), "broadway");
    return seat;
}

GdkSeat *
_xfw_seat_broadway_get_gdk_seat(XfwSeatBroadway *seat) {
    g_return_val_if_fail(XFW_IS_SEAT_BROADWAY(seat), NULL);
    return seat->gdk_seat;
}
