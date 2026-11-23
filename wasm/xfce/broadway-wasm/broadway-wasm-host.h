/*
 * vibeOS Broadway host for wasm32.
 *
 * Upstream GTK 3 Broadway is split into a GDK client (libgdk-3) and a
 * display daemon (broadwayd) that talk over a Unix or TCP socket and share
 * window pixels through POSIX shared memory. A browser page cannot accept
 * sockets, so this host supplies the operating system services both
 * unmodified halves need. It is compiled in one of three roles
 * (BROADWAY_WASM_ROLE):
 *
 *  ALL     one module holding the GDK client and broadwayd, joined by
 *          in-process pipes, with a refcounted shared memory registry in
 *          the single linear memory. Runs on the browser main thread.
 *  CLIENT  a GTK application module in its own Web Worker. Its Broadway
 *          byte stream leaves through postMessage and comes back through a
 *          SharedArrayBuffer ring inside its own linear memory; window
 *          pixels are published by address in that (shared) memory.
 *  DAEMON  broadwayd alone, on the page next to broadway.js. Each client
 *          stream is a pair of pipes fed by JavaScript; shared memory is a
 *          local copy taken from the client's memory when broadwayd opens a
 *          surface and again at every BROADWAY_REQUEST_UPDATE.
 *
 * In ALL and CLIENT roles the host installs a GLib poll function on the
 * default main context, so an unmodified gtk_main () sleeps until a file
 * descriptor, a GLib timeout or browser input is ready: through Asyncify on
 * the browser main thread, through emscripten_futex_wait in a worker.
 *
 * The browser side is a byte stream that carries a genuine HTTP upgrade and
 * RFC 6455 frames to upstream broadway.js.
 */
#ifndef BROADWAY_WASM_HOST_H
#define BROADWAY_WASM_HOST_H

#include <glib.h>
#include <gio/gio.h>

#define BROADWAY_WASM_ROLE_ALL 0
#define BROADWAY_WASM_ROLE_CLIENT 1
#define BROADWAY_WASM_ROLE_DAEMON 2

#ifndef BROADWAY_WASM_ROLE
#define BROADWAY_WASM_ROLE BROADWAY_WASM_ROLE_ALL
#endif

G_BEGIN_DECLS

typedef struct _BroadwayServer BroadwayServer;

/* host, implemented in broadway-wasm-host.c */
void          broadway_wasm_init                 (void);
GMainContext *broadway_wasm_daemon_context       (void);
gboolean      broadway_wasm_pump_daemon          (void);
GIOStream    *broadway_wasm_client_stream        (GError **error);
guint         broadway_wasm_daemon_idle_add_full (gint priority,
                                                  GSourceFunc function,
                                                  gpointer data,
                                                  GDestroyNotify notify);

void         *broadway_wasm_shm_create           (const char *name, gsize size);
void         *broadway_wasm_shm_open             (const char *name, gsize size);
void          broadway_wasm_shm_unlink           (const char *name);
void          broadway_wasm_shm_unmap            (void *ptr);

/* exported to JavaScript (ALL and DAEMON) */
int           broadway_wasm_browser_connect      (void);
int           broadway_wasm_browser_send         (const guint8 *data, int len);
int           broadway_wasm_browser_recv         (guint8 *data, int max);
void          broadway_wasm_browser_close        (void);

/* exported to JavaScript (DAEMON): one in-process stream per client module */
int           broadway_wasm_daemon_client_open   (void);
int           broadway_wasm_daemon_client_write  (int id, const guint8 *data, int len);
int           broadway_wasm_daemon_client_read   (int id, guint8 *data, int max);
void          broadway_wasm_daemon_client_close  (int id);

/* exported to JavaScript (ALL and CLIENT): main loop statistics */
int           broadway_wasm_poll_sleeps          (void);
int           broadway_wasm_poll_calls           (void);

/* patched upstream broadwayd.c */
void          broadway_wasm_daemon_start         (void);
void          broadway_wasm_daemon_accept_client (GIOStream *stream);
void          broadway_wasm_daemon_accept_browser (GIOStream *stream);

/* patched upstream broadway-server.c */
BroadwayServer *broadway_server_new_wasm         (void);
void          broadway_server_wasm_accept_browser (BroadwayServer *server,
                                                   GIOStream *stream);

G_END_DECLS

#endif
