/*
 * libxfce4windowing Broadway backend: the vibeOS wasm32 transport.
 *
 * On wasm32 there are no sockets; the vibeOS Broadway host
 * (wasm/xfce/broadway-wasm/broadway-wasm-host.c) hands out in-process
 * byte streams to broadwayd instead and runs broadwayd when a client waits
 * for a reply. These are the two host functions the manager connection
 * uses, declared here so the backend does not depend on the host's own
 * header. Both are defined by every client role of the host (ALL and
 * CLIENT); the CLIENT role (one GTK application per Web Worker) allows
 * one stream per module, which GDK already holds, so there the second
 * stream is refused with G_IO_ERROR_EXISTS and xfw_screen_get_default ()
 * reports it.
 *
 * Copyright (c) 2026 vibeOS contributors. LGPL-2.1-or-later.
 */

#ifndef __XFW_BROADWAY_TRANSPORT_H__
#define __XFW_BROADWAY_TRANSPORT_H__

#ifdef __EMSCRIPTEN__

#include <gio/gio.h>

G_BEGIN_DECLS

/* a new client stream to the in-process broadwayd ("wasm" display) */
GIOStream *broadway_wasm_client_stream(GError **error);
/* runs pending broadwayd work, or waits for display bytes; TRUE if
 * anything happened */
gboolean broadway_wasm_pump_daemon(void);

G_END_DECLS

#endif /* __EMSCRIPTEN__ */

#endif /* __XFW_BROADWAY_TRANSPORT_H__ */
