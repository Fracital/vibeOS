/*
 * vibeOS Broadway host for wasm32. See broadway-wasm-host.h for why it
 * exists and for the three roles it is built in. Nothing here draws,
 * encodes frames or interprets input: the upstream GDK client, upstream
 * broadwayd and upstream broadway.js do all of that over the streams
 * created here.
 */
#include "broadway-wasm-host.h"

#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include <gio/gunixinputstream.h>
#include <gio/gunixoutputstream.h>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#include <emscripten/stack.h>
#include <emscripten/syscalls.h>
#include <emscripten/threading.h>
#include <poll.h>
#else
#define EMSCRIPTEN_KEEPALIVE
#endif

#define HAS_DAEMON (BROADWAY_WASM_ROLE != BROADWAY_WASM_ROLE_CLIENT)
#define HAS_CLIENT (BROADWAY_WASM_ROLE != BROADWAY_WASM_ROLE_DAEMON)

#if BROADWAY_WASM_ROLE == BROADWAY_WASM_ROLE_DAEMON
#include "broadway-protocol.h"
#endif

typedef struct {
  char *name;
  void *ptr;
  gsize size;
  gint refs;
} ShmRegion;

static GHashTable *shm_by_name;
static GHashTable *shm_by_ptr;
/* DAEMON only: local copies of client surfaces, by name */
static GHashTable *mapped_by_name;

static gboolean
make_pipe (int fds[2], gboolean nonblock_read, gboolean nonblock_write)
{
  if (pipe (fds) != 0)
    return FALSE;
  if (nonblock_read)
    fcntl (fds[0], F_SETFL, fcntl (fds[0], F_GETFL) | O_NONBLOCK);
  if (nonblock_write)
    fcntl (fds[1], F_SETFL, fcntl (fds[1], F_GETFL) | O_NONBLOCK);
  return TRUE;
}

static GIOStream *
stream_from_fds (int read_fd, int write_fd)
{
  GInputStream *in = g_unix_input_stream_new (read_fd, TRUE);
  GOutputStream *out = g_unix_output_stream_new (write_fd, TRUE);
  GIOStream *stream = g_simple_io_stream_new (in, out);

  g_object_unref (in);
  g_object_unref (out);
  return stream;
}

static int
write_all (int fd, const guint8 *data, gsize len)
{
  gsize done = 0;

  while (done < len)
    {
      ssize_t res = write (fd, data + done, len - done);
      if (res < 0)
        {
          if (errno == EINTR)
            continue;
          return -errno;
        }
      done += res;
    }
  return done;
}

static ShmRegion *
shm_region_new (const char *name, void *ptr, gsize size)
{
  ShmRegion *region = g_new0 (ShmRegion, 1);

  region->name = g_strdup (name);
  region->ptr = ptr;
  region->size = size;
  region->refs = 1;
  g_hash_table_insert (shm_by_ptr, region->ptr, region);
  return region;
}

static void
shm_region_free (ShmRegion *region)
{
  g_hash_table_remove (shm_by_ptr, region->ptr);
  if (g_hash_table_lookup (shm_by_name, region->name) == region)
    g_hash_table_remove (shm_by_name, region->name);
  if (mapped_by_name != NULL && g_hash_table_lookup (mapped_by_name, region->name) == region)
    g_hash_table_remove (mapped_by_name, region->name);
  g_free (region->ptr);
  g_free (region->name);
  g_free (region);
}

static void
shm_tables_init (void)
{
  if (shm_by_name != NULL)
    return;
  shm_by_name = g_hash_table_new (g_str_hash, g_str_equal);
  shm_by_ptr = g_hash_table_new (NULL, NULL);
}

void
broadway_wasm_shm_unmap (void *ptr)
{
  ShmRegion *region = g_hash_table_lookup (shm_by_ptr, ptr);

  if (region == NULL)
    return;
  if (--region->refs > 0)
    return;
  shm_region_free (region);
}

/* ------------------------------------------------------------------ */
/* daemon side: ALL and DAEMON                                         */
/* ------------------------------------------------------------------ */
#if HAS_DAEMON

static GMainContext *daemon_context;
static int browser_to_daemon = -1;
static int daemon_to_browser = -1;

EMSCRIPTEN_KEEPALIVE void
broadway_wasm_init (void)
{
  if (daemon_context != NULL)
    return;

  shm_tables_init ();
  daemon_context = g_main_context_new ();
  g_main_context_push_thread_default (daemon_context);
  broadway_wasm_daemon_start ();
  g_main_context_pop_thread_default (daemon_context);
}

GMainContext *
broadway_wasm_daemon_context (void)
{
  return daemon_context;
}

/* Runs pending daemon work: client requests, browser input and idles.
 * broadwayd has no timeouts, so this never needs to sleep. */
EMSCRIPTEN_KEEPALIVE gboolean
broadway_wasm_pump_daemon (void)
{
  gboolean dispatched = FALSE;
  int i;

  if (daemon_context == NULL)
    return FALSE;

  g_main_context_push_thread_default (daemon_context);
  for (i = 0; i < 256 && g_main_context_iteration (daemon_context, FALSE); i++)
    dispatched = TRUE;
  g_main_context_pop_thread_default (daemon_context);

  return dispatched;
}

guint
broadway_wasm_daemon_idle_add_full (gint priority,
                                    GSourceFunc function,
                                    gpointer data,
                                    GDestroyNotify notify)
{
  GSource *source = g_idle_source_new ();
  guint id;

  g_source_set_priority (source, priority);
  g_source_set_callback (source, function, data, notify);
  id = g_source_attach (source, daemon_context);
  g_source_unref (source);
  return id;
}

/* Opens the browser byte stream. JavaScript then writes a real HTTP
 * upgrade request and RFC 6455 frames, exactly as a WebSocket would. */
EMSCRIPTEN_KEEPALIVE int
broadway_wasm_browser_connect (void)
{
  int in[2], out[2];
  GIOStream *daemon_side;

  broadway_wasm_init ();
  broadway_wasm_browser_close ();

  if (!make_pipe (in, TRUE, TRUE) || !make_pipe (out, TRUE, FALSE))
    return -errno;

  browser_to_daemon = in[1];
  daemon_to_browser = out[0];
  daemon_side = stream_from_fds (in[0], out[1]);

  g_main_context_push_thread_default (daemon_context);
  broadway_wasm_daemon_accept_browser (daemon_side);
  g_main_context_pop_thread_default (daemon_context);
  g_object_unref (daemon_side);
  return 0;
}

EMSCRIPTEN_KEEPALIVE int
broadway_wasm_browser_send (const guint8 *data, int len)
{
  int res;

  if (browser_to_daemon < 0)
    return -EPIPE;

  res = write_all (browser_to_daemon, data, len);
  if (res < 0)
    return res;

  /* deliver each browser message on its own, as a socket read would.
   * broadwayd stamps key events with the focused window at parse time but
   * moves focus on a button press at process time, so a click and the keys
   * typed after it must not be parsed in one batch. */
  broadway_wasm_pump_daemon ();
  return res;
}

EMSCRIPTEN_KEEPALIVE int
broadway_wasm_browser_recv (guint8 *data, int max)
{
  ssize_t res;

  if (daemon_to_browser < 0)
    return -EPIPE;

  res = read (daemon_to_browser, data, max);
  if (res < 0)
    return (errno == EAGAIN || errno == EWOULDBLOCK) ? 0 : -errno;
  if (res == 0)
    return -EPIPE;
  return res;
}

EMSCRIPTEN_KEEPALIVE void
broadway_wasm_browser_close (void)
{
  if (browser_to_daemon >= 0)
    close (browser_to_daemon);
  if (daemon_to_browser >= 0)
    close (daemon_to_browser);
  browser_to_daemon = -1;
  daemon_to_browser = -1;
}

#endif /* HAS_DAEMON */

#if defined(__EMSCRIPTEN__)
/* Runs one poll syscall over the entries with a nonnegative fd and copies
 * revents back; entries with a negative fd get revents 0 and are ignored,
 * as POSIX requires. Emscripten 7.0.1 reports POLLNVAL for them (pollOne ()
 * in libsyscall.js), so g_spawn_sync (), which polls { stdout, -1 } when it
 * captures only stdout, would never sleep and spin. The same filter is in
 * session-wasm/proc/vibeos-proc-poll.c. Returns the syscall's result
 * (negative errno on error). The compacted array lives on the caller's
 * stack, which stays valid while a proxied blocking poll waits, because the
 * caller blocks until it returns. */
static int
poll_syscall_live (struct pollfd *fds, nfds_t nfds, int timeout, gboolean block)
{
  struct pollfd live[128];
  nfds_t map[128];
  nfds_t n = 0, i;
  int res;

  for (i = 0; i < nfds; i++)
    {
      fds[i].revents = 0;
      if (fds[i].fd < 0)
        continue;
      /* more descriptors than a GLib main loop watches: unfiltered */
      if (n == G_N_ELEMENTS (live))
        return block ? __syscall_poll (fds, nfds, timeout)
                     : __syscall_poll_nonblocking (fds, nfds);
      live[n] = fds[i];
      map[n++] = i;
    }
  if (n == nfds)
    return block ? __syscall_poll (fds, nfds, timeout)
                 : __syscall_poll_nonblocking (fds, nfds);
  res = block ? __syscall_poll (live, n, timeout)
              : __syscall_poll_nonblocking (live, n);
  for (i = 0; i < n; i++)
    fds[map[i]].revents = live[i].revents;
  return res;
}
#endif

/* ------------------------------------------------------------------ */
/* ALL: client and daemon in one linear memory                         */
/* ------------------------------------------------------------------ */
#if BROADWAY_WASM_ROLE == BROADWAY_WASM_ROLE_ALL

/* Called by the patched GDK client in place of g_socket_client_connect. */
static void install_poll_func (void);

GIOStream *
broadway_wasm_client_stream (GError **error)
{
  int to_daemon[2], to_client[2];
  GIOStream *daemon_side, *client_side;

  broadway_wasm_init ();

  if (!make_pipe (to_daemon, TRUE, FALSE) || !make_pipe (to_client, TRUE, FALSE))
    {
      g_set_error (error, G_IO_ERROR, g_io_error_from_errno (errno),
                   "Unable to create Broadway client pipes: %s", g_strerror (errno));
      return NULL;
    }

  daemon_side = stream_from_fds (to_daemon[0], to_client[1]);
  client_side = stream_from_fds (to_client[0], to_daemon[1]);

  g_main_context_push_thread_default (daemon_context);
  broadway_wasm_daemon_accept_client (daemon_side);
  g_main_context_pop_thread_default (daemon_context);
  g_object_unref (daemon_side);

  install_poll_func ();
  return client_side;
}

void *
broadway_wasm_shm_create (const char *name, gsize size)
{
  ShmRegion *region;

  shm_tables_init ();
  if (g_hash_table_contains (shm_by_name, name))
    return NULL;

  region = shm_region_new (name, g_malloc0 (MAX (size, 1)), size);
  g_hash_table_insert (shm_by_name, region->name, region);
  return region->ptr;
}

/* Maps an existing region and unlinks its name, as broadwayd does. */
void *
broadway_wasm_shm_open (const char *name, gsize size)
{
  ShmRegion *region = g_hash_table_lookup (shm_by_name, name);

  if (region == NULL || region->size < size)
    {
      g_printerr ("broadway-wasm: no shared surface %s of %" G_GSIZE_FORMAT " bytes\n", name, size);
      return NULL;
    }

  region->refs++;
  g_hash_table_remove (shm_by_name, name);
  return region->ptr;
}

void
broadway_wasm_shm_unlink (const char *name)
{
  g_hash_table_remove (shm_by_name, name);
}

/* Suspends the whole wasm call stack (Asyncify) and returns to the browser
 * event loop until JavaScript wakes it or ms milliseconds pass. Only the
 * functions listed in ASYNCIFY_ONLY in build-broadway-wasm.sh may be on the
 * stack: main, gtk_main, g_main_loop_run, the GLib iterate function, this
 * poll function and its function pointer cast thunk. */
EM_ASYNC_JS (int, broadway_wasm_js_sleep, (int ms), {
  return await Module.broadwayHost.sleep(ms);
});

/* the browser main thread cannot block, so a nested main loop (deeper than
 * the first one, for example gtk_dialog_run ()) cannot suspend through the
 * uninstrumented frames above it; it polls without sleeping instead */
static uintptr_t top_poll_sp;
static gint64 last_yield;
static gboolean warned_nested;

#define SLEEP_CAP_MS 500
#define YIELD_EVERY_US 50000

/* With Asyncify, emscripten's poll () with a nonzero timeout becomes a
 * suspending import, and GLib calls it from frames that are not
 * instrumented (g_unix_output_stream_write () polls with -1 before every
 * write). The browser main thread can only suspend in broadway_wasm_poll (),
 * so every other poll () there is the readiness probe it was before
 * Asyncify. Other threads (a GLib worker thread, for example) keep the
 * blocking poll proxied to the main thread, as libc's poll () does. This
 * definition replaces libc's poll.o at link time. */
int
poll (struct pollfd *fds, nfds_t nfds, int timeout)
{
  int res;

  if (timeout != 0 && !emscripten_is_main_browser_thread ())
    res = poll_syscall_live (fds, nfds, timeout, TRUE);
  else
    res = poll_syscall_live (fds, nfds, 0, FALSE);

  if (res < 0)
    {
      errno = -res;
      return -1;
    }
  return res;
}

#endif /* ALL */

/* Selection messages use the client worker's page connection, independent
 * of the display byte streams. The worker schedules received messages on
 * GTK's main context rather than calling GDK on the runtime thread. */
#if HAS_CLIENT
#if BROADWAY_WASM_ROLE == BROADWAY_WASM_ROLE_CLIENT
extern void vibeos_broadway_selection_receive (const char *kind,
    const char *selection, guint32 owner, guint32 request, const char *target,
    const char *type, gint format, const guchar *data, gint length, gboolean atoms);

typedef struct {
  gchar *kind, *selection, *target, *type;
  guint32 owner, request;
  gint format, length;
  gboolean atoms;
  guchar *data;
} SelectionDelivery;

static gboolean
selection_deliver_idle (gpointer value)
{
  SelectionDelivery *message = value;
  vibeos_broadway_selection_receive (message->kind, message->selection,
    message->owner, message->request, message->target, message->type,
    message->format, message->data, message->length, message->atoms);
  g_free (message->kind);
  g_free (message->selection);
  g_free (message->target);
  g_free (message->type);
  g_free (message->data);
  g_free (message);
  return G_SOURCE_REMOVE;
}

EMSCRIPTEN_KEEPALIVE void
broadway_wasm_selection_deliver (const char *kind, const char *selection,
    guint32 owner, guint32 request, const char *target, const char *type,
    gint format, const guchar *data, gint length, gboolean atoms)
{
  SelectionDelivery *message;
  if (!kind || length < 0 || (length && !data))
    return;
  message = g_new0 (SelectionDelivery, 1);
  message->kind = g_strdup (kind);
  message->selection = g_strdup (selection);
  message->target = g_strdup (target);
  message->type = g_strdup (type);
  message->owner = owner;
  message->request = request;
  message->format = format;
  message->length = length;
  message->atoms = atoms;
  message->data = length ? g_memdup (data, length) : NULL;
  g_idle_add_full (G_PRIORITY_DEFAULT, selection_deliver_idle, message, NULL);
}
#endif

gboolean
broadway_wasm_selection_available (void)
{
#if BROADWAY_WASM_ROLE == BROADWAY_WASM_ROLE_CLIENT
  return MAIN_THREAD_EM_ASM_INT ({
    return Module.broadwayHost && typeof Module.broadwayHost.selection === 'function';
  });
#else
  return FALSE;
#endif
}

void
broadway_wasm_selection_send (const char *kind, const char *selection,
    guint32 owner, guint32 request, const char *target, guint32 timestamp,
    const char *type, int format, const void *bytes, int length, gboolean atoms)
{
#if BROADWAY_WASM_ROLE == BROADWAY_WASM_ROLE_CLIENT
  MAIN_THREAD_EM_ASM ({
    const host = Module.broadwayHost;
    if (!host || typeof host.selection !== 'function') return;
    const message = { type: UTF8ToString($0) };
    if ($1) message.selection = UTF8ToString($1);
    if ($2) message.owner = $2 >>> 0;
    if ($3) message.request = $3 >>> 0;
    if ($4) message.target = UTF8ToString($4);
    if (message.type === 'selection-claim') message.timestamp = $5 >>> 0;
    if (message.type === 'selection-reply') {
      message.data = null;
      if ($7 && $6) {
        const bytes = HEAPU8.slice($8, $8 + $9);
        message.data = ({ type: UTF8ToString($6), format: $7, bytes: bytes });
        if ($10) {
          message.data.atoms = new TextDecoder().decode(bytes).split('\0').slice(0, -1);
          message.data.bytes = new Uint8Array();
        }
      }
    }
    host.selection(message);
  }, kind, selection, owner, request, target, timestamp, type, format, bytes, length, atoms);
#endif
}
#endif /* HAS_CLIENT */

/* ------------------------------------------------------------------ */
/* CLIENT: a GTK module in a worker, streams over postMessage          */
/* ------------------------------------------------------------------ */
#if BROADWAY_WASM_ROLE == BROADWAY_WASM_ROLE_CLIENT

/* A client module may hold several streams to broadwayd: GDK's display
 * connection and, for example, libxfce4windowing's manager connection.
 * Each one is a pipe pair here and a separate broadwayd client on the page.
 *
 * Client to daemon bytes always leave through the module's main runtime
 * thread (postMessage). Daemon to client bytes arrive in one of two ways,
 * chosen when the first stream opens:
 *
 *  ring  main () runs on the worker's own thread (gtk-client.wasm) and
 *        sleeps there in emscripten_futex_wait, so the worker's event loop
 *        never runs. The page copies bytes into a ring per stream inside
 *        this module's shared linear memory and bumps the module's
 *        doorbell word, which the sleeping thread waits on.
 *  pipe  main () runs on a pthread (-sPROXY_TO_PTHREAD, xfce4-panel), so
 *        the worker's own thread is free: the worker script writes the
 *        bytes straight into the stream's pipe with
 *        broadway_wasm_client_deliver (). GDK's stream source then wakes
 *        GLib's ordinary blocking poll, like a socket would, and so do D-Bus
 *        and every other file descriptor the main loop watches. */

/* daemon to client ring of one stream. The page is the only producer and
 * advances head; this module is the only consumer and advances tail. seq
 * changes on every page write. The layout is shared with
 * www/broadway-split.js. */
typedef struct {
  _Atomic guint32 seq;
  _Atomic guint32 head;
  _Atomic guint32 tail;
  _Atomic guint32 closed;
  guint32 cap;
  guint32 reserved[3];
  guint8 data[];
} BroadwayWasmRing;

#define RING_CAP (1u << 20)
#define MAX_STREAMS 8

typedef struct {
  gboolean used;
  BroadwayWasmRing *ring;   /* ring mode only */
  int out_fd;               /* GDK writes, flushed to the page */
  int in_fd;                /* the page's bytes, read by GDK */
  int client_read_fd;       /* the end GDK reads (for reply waits) */
} ClientStream;

typedef enum {
  TRANSPORT_NONE,
  TRANSPORT_RING,
  TRANSPORT_PIPE,
} ClientTransport;

static ClientStream streams[MAX_STREAMS];
static ClientTransport transport;
/* ring mode: bumped by the page after it wrote any ring of this module */
static _Atomic guint32 doorbell;
static GMutex flush_lock;
static guint8 flush_buffer[65536];

static void
js_client_open (int stream, void *ring, int cap, void *bell)
{
  MAIN_THREAD_EM_ASM ({
    Module.broadwayHost.open($0, $1, $2, $3, wasmMemory);
  }, stream, ring, cap, bell);
}

static void
js_client_send (int stream, const guint8 *data, int len)
{
  MAIN_THREAD_EM_ASM ({
    Module.broadwayHost.send($0, HEAPU8.slice($1, $1 + $2));
  }, stream, data, len);
}

static void
js_shm_publish (const char *name, void *ptr, int size)
{
  MAIN_THREAD_EM_ASM ({
    Module.broadwayHost.shmPublish(UTF8ToString($0), $1, $2);
  }, name, ptr, size);
}

static void
js_shm_forget (const char *name)
{
  MAIN_THREAD_EM_ASM ({
    Module.broadwayHost.shmForget(UTF8ToString($0));
  }, name);
}

void
broadway_wasm_init (void)
{
  shm_tables_init ();
}

/* The file descriptors live on this module's main runtime thread (the
 * worker); calls from other threads are proxied there.
 *
 * ring mode: while gtk_main () sleeps in emscripten_futex_wait on that very
 * thread, the worker's event loop never runs, and emscripten completes a
 * proxied blocking poll () asynchronously, which needs that loop: a thread
 * such as GLib's worker would wait forever. Synchronous proxied calls are
 * served during the sleep, so other threads probe without blocking and back
 * off, up to 250 ms, between probes. In a session process (the vibeOS
 * process runtime, session-wasm/proc/vibeos-proc.c) the wait between probes
 * is on the process's change word instead, which every write (), close ()
 * and inbox frame advances, so it ends as soon as data arrives; the backoff
 * stays as its limit. A module without that runtime sleeps.
 *
 * pipe mode: the main runtime thread is free, so a blocking poll () from
 * any thread is libc's, proxied and completed as soon as a descriptor is
 * ready.
 *
 * This definition replaces libc's poll.o at link time. */
extern uint32_t vibeos_proc_change_word (void) __attribute__ ((weak));
extern void vibeos_proc_change_wait (uint32_t word, double ms) __attribute__ ((weak));

int
poll (struct pollfd *fds, nfds_t nfds, int timeout)
{
  gint64 deadline;
  double backoff = 1;
  gboolean change_wait = vibeos_proc_change_word != NULL && vibeos_proc_change_wait != NULL;
  int res;

  if (timeout == 0 || emscripten_is_main_runtime_thread ())
    {
      res = poll_syscall_live (fds, nfds, 0, FALSE);
      goto done;
    }
  if (transport == TRANSPORT_PIPE)
    {
      res = poll_syscall_live (fds, nfds, timeout, TRUE);
      goto done;
    }

  deadline = timeout < 0 ? G_MAXINT64 : g_get_monotonic_time () + (gint64) timeout * 1000;
  for (;;)
    {
      gint64 now;
      uint32_t word = change_wait ? vibeos_proc_change_word () : 0;

      res = poll_syscall_live (fds, nfds, 0, FALSE);
      if (res != 0)
        break;
      now = g_get_monotonic_time ();
      if (now >= deadline)
        break;
      if (change_wait)
        vibeos_proc_change_wait (word, MIN (backoff, (deadline - now) / 1000.0));
      else
        emscripten_thread_sleep (MIN (backoff, (deadline - now) / 1000.0));
      backoff = MIN (backoff * 2, 250);
    }

 done:
  if (res < 0)
    {
      errno = -res;
      return -1;
    }
  return res;
}

static void install_poll_func (void);

GIOStream *
broadway_wasm_client_stream (GError **error)
{
  int to_daemon[2], to_client[2];
  ClientStream *stream;
  int id;

  broadway_wasm_init ();
  for (id = 0; id < MAX_STREAMS && streams[id].used; id++)
    ;
  if (id == MAX_STREAMS)
    {
      g_set_error (error, G_IO_ERROR, G_IO_ERROR_TOO_MANY_OPEN_FILES,
                   "This module already has %d Broadway display streams", MAX_STREAMS);
      return NULL;
    }

  if (!make_pipe (to_daemon, TRUE, FALSE) || !make_pipe (to_client, TRUE, FALSE))
    {
      g_set_error (error, G_IO_ERROR, g_io_error_from_errno (errno),
                   "Unable to create Broadway client pipes: %s", g_strerror (errno));
      return NULL;
    }

  if (transport == TRANSPORT_NONE)
    transport = emscripten_is_main_runtime_thread () ? TRANSPORT_RING : TRANSPORT_PIPE;

  stream = &streams[id];
  memset (stream, 0, sizeof *stream);
  stream->used = TRUE;
  stream->out_fd = to_daemon[0];
  stream->in_fd = to_client[1];
  stream->client_read_fd = to_client[0];
  if (transport == TRANSPORT_RING)
    {
      stream->ring = aligned_alloc (16, sizeof (BroadwayWasmRing) + RING_CAP);
      memset (stream->ring, 0, sizeof (BroadwayWasmRing));
      stream->ring->cap = RING_CAP;
      js_client_open (id, stream->ring, RING_CAP, (void *) &doorbell);
    }
  else
    js_client_open (id, NULL, 0, NULL);

  install_poll_func ();
  return stream_from_fds (to_client[0], to_daemon[1]);
}

/* client to daemon: whatever was written to any stream since the last
 * flush, in order per stream */
static gboolean
client_flush (void)
{
  gboolean moved = FALSE;
  int id;

  g_mutex_lock (&flush_lock);
  for (id = 0; id < MAX_STREAMS; id++)
    {
      if (!streams[id].used || streams[id].out_fd < 0)
        continue;
      for (;;)
        {
          ssize_t res = read (streams[id].out_fd, flush_buffer, sizeof flush_buffer);
          if (res <= 0)
            break;
          js_client_send (id, flush_buffer, res);
          moved = TRUE;
        }
    }
  g_mutex_unlock (&flush_lock);
  return moved;
}

/* ring mode, daemon to client: copy each ring into the pipe GDK reads */
static gboolean
client_ingest (void)
{
  gboolean moved = FALSE;
  int id;

  for (id = 0; id < MAX_STREAMS; id++)
    {
      ClientStream *stream = &streams[id];
      BroadwayWasmRing *ring = stream->ring;
      guint32 head, tail;

      if (!stream->used || ring == NULL || stream->in_fd < 0)
        continue;

      head = atomic_load (&ring->head);
      tail = atomic_load (&ring->tail);
      while (tail != head)
        {
          guint32 offset = tail % ring->cap;
          guint32 count = MIN (head - tail, ring->cap - offset);

          write_all (stream->in_fd, ring->data + offset, count);
          tail += count;
          moved = TRUE;
        }
      atomic_store (&ring->tail, tail);

      if (atomic_load (&ring->closed))
        {
          /* broadwayd dropped this stream: its reader sees end of stream */
          close (stream->in_fd);
          stream->in_fd = -1;
          moved = TRUE;
        }
    }
  return moved;
}

/* pipe mode: called on the main runtime thread by the worker script with
 * bytes broadwayd sent to stream id (len 0 for end of stream) */
EMSCRIPTEN_KEEPALIVE int
broadway_wasm_client_deliver (int id, const guint8 *data, int len)
{
  if (id < 0 || id >= MAX_STREAMS || !streams[id].used || streams[id].in_fd < 0)
    return -EBADF;
  if (len > 0)
    return write_all (streams[id].in_fd, data, len);
  close (streams[id].in_fd);
  streams[id].in_fd = -1;
  return 0;
}

/* pipe mode: true while any stream has unread bytes or has ended */
static gboolean
client_wait_readable (int timeout_ms)
{
  struct pollfd fds[MAX_STREAMS];
  nfds_t n = 0;
  int id;

  for (id = 0; id < MAX_STREAMS; id++)
    if (streams[id].used)
      {
        fds[n].fd = streams[id].client_read_fd;
        fds[n].events = POLLIN;
        fds[n].revents = 0;
        n++;
      }
  return n > 0 && poll (fds, n, timeout_ms) > 0;
}

/* A stream waits for a reply (GDK: sync, grabs, new window ids;
 * libxfce4windowing: its toplevel snapshot). This thread may block, so
 * send what is pending and wait for bytes from the page. TRUE if anything
 * moved; the caller then reads its stream again. */
gboolean
broadway_wasm_pump_daemon (void)
{
  guint32 bell;

  if (transport == TRANSPORT_NONE)
    return FALSE;

  if (transport == TRANSPORT_PIPE)
    {
      client_flush ();
      return client_wait_readable (1000);
    }

  bell = atomic_load (&doorbell);
  if (client_flush () | client_ingest ())
    return TRUE;
  emscripten_futex_wait ((void *) &doorbell, bell, 1000);
  return client_ingest ();
}

void *
broadway_wasm_shm_create (const char *name, gsize size)
{
  ShmRegion *region;

  shm_tables_init ();
  if (g_hash_table_contains (shm_by_name, name))
    return NULL;

  /* this linear memory is a SharedArrayBuffer; the page copies from it */
  region = shm_region_new (name, g_malloc0 (MAX (size, 1)), size);
  g_hash_table_insert (shm_by_name, region->name, region);
  js_shm_publish (name, region->ptr, size);
  return region->ptr;
}

void *
broadway_wasm_shm_open (const char *name, gsize size)
{
  g_printerr ("broadway-wasm: a client module cannot open daemon surfaces\n");
  return NULL;
}

void
broadway_wasm_shm_unlink (const char *name)
{
  js_shm_forget (name);
}

#endif /* CLIENT */

/* ------------------------------------------------------------------ */
/* GLib poll function: ALL and CLIENT                                  */
/* ------------------------------------------------------------------ */
#if HAS_CLIENT

static int poll_calls;
static int poll_sleeps;

EMSCRIPTEN_KEEPALIVE int broadway_wasm_poll_calls (void) { return poll_calls; }
EMSCRIPTEN_KEEPALIVE int broadway_wasm_poll_sleeps (void) { return poll_sleeps; }

/* Polls like g_poll (), but when nothing is ready and GLib allows a
 * timeout it moves the Broadway stream, then sleeps until the timeout, a
 * byte from the display or (in a worker) a proxied call from another
 * thread, and polls again. GLib computes the timeout from its own sources,
 * so g_timeout_add () and g_timeout_add_seconds () fire on schedule. */
static gint
broadway_wasm_poll (GPollFD *fds, guint nfds, gint timeout)
{
  gint64 start = g_get_monotonic_time ();
  gint res;

#if BROADWAY_WASM_ROLE == BROADWAY_WASM_ROLE_ALL
  uintptr_t sp = emscripten_stack_get_current ();
  gboolean can_sleep;

  if (sp > top_poll_sp)
    top_poll_sp = sp;
  can_sleep = sp == top_poll_sp;
  if (!can_sleep && !warned_nested)
    {
      warned_nested = TRUE;
      g_printerr ("broadway-wasm: nested main loop on the browser main thread cannot sleep\n");
    }
#endif

  poll_calls++;
  for (;;)
    {
      gint64 elapsed;
      double wait_ms;

#if BROADWAY_WASM_ROLE == BROADWAY_WASM_ROLE_ALL
      /* a client that never runs out of work must still let the browser
       * paint and deliver input */
      if (can_sleep && g_get_monotonic_time () - last_yield > YIELD_EVERY_US)
        {
          broadway_wasm_js_sleep (0);
          last_yield = g_get_monotonic_time ();
        }
      broadway_wasm_pump_daemon ();
#else
      guint32 bell = atomic_load (&doorbell);

      client_flush ();
      if (transport == TRANSPORT_PIPE)
        {
          /* the worker thread is free: GLib's own blocking poll wakes on
           * display bytes (the stream's pipe) and on every other fd */
          return g_poll (fds, nfds, timeout);
        }
      client_ingest ();
#endif

      res = g_poll (fds, nfds, 0);
      if (res != 0 || timeout == 0)
        return res;
#if BROADWAY_WASM_ROLE == BROADWAY_WASM_ROLE_ALL
      if (!can_sleep)
        return res;
#endif

      elapsed = (g_get_monotonic_time () - start) / 1000;
      if (timeout > 0 && elapsed >= timeout)
        return 0;
      wait_ms = timeout < 0 ? INFINITY : timeout - elapsed;

      poll_sleeps++;
#if BROADWAY_WASM_ROLE == BROADWAY_WASM_ROLE_ALL
      /* a GLib worker thread signals the context through a pipe write
       * proxied to this thread; Asyncify cannot see it, so re-check */
      broadway_wasm_js_sleep (MIN (wait_ms, SLEEP_CAP_MS));
      last_yield = g_get_monotonic_time ();
#else
      emscripten_futex_wait ((void *) &doorbell, bell, wait_ms);
#endif
    }
}

static void
install_poll_func (void)
{
  static gboolean installed;

  if (installed)
    return;
  installed = TRUE;
  g_main_context_set_poll_func (g_main_context_default (), broadway_wasm_poll);
}

#endif /* HAS_CLIENT */

/* ------------------------------------------------------------------ */
/* DAEMON: client streams from other modules                           */
/* ------------------------------------------------------------------ */
#if BROADWAY_WASM_ROLE == BROADWAY_WASM_ROLE_DAEMON

#define MAX_CLIENTS 64

typedef struct {
  gboolean used;
  int to_daemon;
  int from_daemon;
  guint8 head[sizeof (BroadwayRequestUpdate)];
  gsize head_len;
  guint32 skip;
} DaemonClient;

static DaemonClient clients[MAX_CLIENTS];

/* broadwayd runs on the browser main thread, where nothing else runs while
 * it waits: the page reads what broadwayd wrote to a client or to
 * broadway.js only after the call into broadwayd returns
 * (broadway-split.js, drainAll ()). GLib's g_unix_output_stream_write ()
 * polls the descriptor for POLLOUT with timeout -1 before every write and
 * polls again while there is none. Emscripten's pipe reports POLLOUT only
 * while at most 64 KiB minus PIPE_BUF is queued (libpipefs.js), and on the
 * main thread poll () can only probe. So one dispatch that queued more than
 * that for one reader (WATCH_TOPLEVELS answers every listed toplevel with
 * its 64x64 icon, then the stacking) made broadwayd spin in that poll
 * forever, with the page frozen, because the reader that would empty the
 * pipe is the page itself.
 *
 * A blocking write to an Emscripten pipe never waits: it appends whatever
 * is queued (only O_NONBLOCK writers are held to the pipe's capacity). So
 * on the main thread this poll () reports the write end of every blocking
 * pipe writable: the write that follows completes at once and the page
 * drains the bytes after the dispatch. Readiness is otherwise the
 * syscall's. Other threads (none in broadwayd today) keep the blocking poll
 * proxied to the main thread, as libc's poll () does. This definition
 * replaces libc's poll.o at link time, as the ALL role's does. */
int
poll (struct pollfd *fds, nfds_t nfds, int timeout)
{
  gboolean main_thread = emscripten_is_main_browser_thread ();
  int res;
  nfds_t i;

  res = poll_syscall_live (fds, nfds, main_thread ? 0 : timeout, !main_thread && timeout != 0);
  if (res < 0)
    {
      errno = -res;
      return -1;
    }
  if (!main_thread)
    return res;

  for (i = 0; i < nfds; i++)
    {
      struct stat st;
      int flags;

      if (fds[i].fd < 0 || !(fds[i].events & POLLOUT)
          || (fds[i].revents & (POLLOUT | POLLERR | POLLHUP | POLLNVAL)))
        continue;
      flags = fcntl (fds[i].fd, F_GETFL);
      if (flags < 0 || (flags & O_NONBLOCK) || fstat (fds[i].fd, &st) != 0 || !S_ISFIFO (st.st_mode))
        continue;
      if (fds[i].revents == 0)
        res++;
      fds[i].revents |= POLLOUT;
    }
  return res;
}

/* Copies size bytes of the client's surface name into dst. The page looks
 * the name up in what the client modules published and returns a view of
 * that client's shared linear memory. */
EM_JS (int, broadway_wasm_js_shm_fetch, (const char *name, void *dst, int size), {
  const src = Module.broadwayHost.shmSource(UTF8ToString(name), size);
  if(!src)return 0;
  HEAPU8.set(src, dst);
  return 1;
});

void *
broadway_wasm_shm_create (const char *name, gsize size)
{
  g_printerr ("broadway-wasm: the daemon module does not create surfaces\n");
  return NULL;
}

/* broadwayd maps a client surface. The mapping is a local copy; it is
 * refreshed from the client before every later BROADWAY_REQUEST_UPDATE
 * that names it (see daemon_client_scan ()). */
void *
broadway_wasm_shm_open (const char *name, gsize size)
{
  ShmRegion *region;
  void *ptr;

  shm_tables_init ();
  if (mapped_by_name == NULL)
    mapped_by_name = g_hash_table_new (g_str_hash, g_str_equal);

  ptr = g_malloc (MAX (size, 1));
  if (!broadway_wasm_js_shm_fetch (name, ptr, size))
    {
      g_printerr ("broadway-wasm: no shared surface %s of %" G_GSIZE_FORMAT " bytes\n", name, size);
      g_free (ptr);
      return NULL;
    }

  region = shm_region_new (name, ptr, size);
  g_hash_table_insert (mapped_by_name, region->name, region);
  return ptr;
}

void
broadway_wasm_shm_unlink (const char *name)
{
}

static void
shm_refresh (const char *name, gsize size)
{
  ShmRegion *region;

  if (mapped_by_name == NULL)
    return;
  region = g_hash_table_lookup (mapped_by_name, name);
  if (region == NULL || region->size < size)
    return;
  broadway_wasm_js_shm_fetch (name, region->ptr, size);
}

static gsize
request_head_size (const guint8 *head)
{
  BroadwayRequestBase base;
  gsize size;

  memcpy (&base, head, sizeof base);
  size = MAX (base.size, sizeof base);
  if (base.type == BROADWAY_REQUEST_UPDATE)
    return MIN (size, sizeof (BroadwayRequestUpdate));
  return sizeof base;
}

/* Walks the request framing (every request starts with its size) and, for
 * each BROADWAY_REQUEST_UPDATE, refreshes the local copy of the surface it
 * names before broadwayd reads it. This is correct without a lock because
 * GDK sends UPDATE and then blocks in gdk_display_sync () until broadwayd
 * has processed it (update_dirty_windows_and_sync () in
 * gdkwindow-broadway.c), so the client cannot paint that surface between
 * this copy and the daemon's read of it. */
static void
daemon_client_scan (DaemonClient *client, const guint8 *data, gsize len)
{
  while (len > 0)
    {
      gsize target, count;

      if (client->skip > 0)
        {
          count = MIN (client->skip, len);
          client->skip -= count;
          data += count;
          len -= count;
          continue;
        }

      target = sizeof (BroadwayRequestBase);
      if (client->head_len >= target)
        target = request_head_size (client->head);
      count = MIN (target - client->head_len, len);
      memcpy (client->head + client->head_len, data, count);
      client->head_len += count;
      data += count;
      len -= count;

      if (client->head_len < sizeof (BroadwayRequestBase))
        continue;
      target = request_head_size (client->head);
      if (client->head_len < target)
        continue;

      {
        BroadwayRequestBase base;

        memcpy (&base, client->head, sizeof base);
        if (base.type == BROADWAY_REQUEST_UPDATE && target == sizeof (BroadwayRequestUpdate))
          {
            BroadwayRequestUpdate update;
            char name[sizeof update.name + 1];

            memcpy (&update, client->head, sizeof update);
            memcpy (name, update.name, sizeof update.name);
            name[sizeof update.name] = 0;
            shm_refresh (name, (gsize) update.width * update.height * 4);
          }
        client->skip = MAX (base.size, client->head_len) - client->head_len;
        client->head_len = 0;
      }
    }
}

EMSCRIPTEN_KEEPALIVE int
broadway_wasm_daemon_client_open (void)
{
  int to_daemon[2], to_client[2];
  GIOStream *daemon_side;
  int id;

  broadway_wasm_init ();
  for (id = 0; id < MAX_CLIENTS && clients[id].used; id++)
    ;
  if (id == MAX_CLIENTS)
    return -EMFILE;

  if (!make_pipe (to_daemon, TRUE, FALSE) || !make_pipe (to_client, TRUE, FALSE))
    return -errno;

  memset (&clients[id], 0, sizeof clients[id]);
  clients[id].used = TRUE;
  clients[id].to_daemon = to_daemon[1];
  clients[id].from_daemon = to_client[0];

  daemon_side = stream_from_fds (to_daemon[0], to_client[1]);
  g_main_context_push_thread_default (daemon_context);
  broadway_wasm_daemon_accept_client (daemon_side);
  g_main_context_pop_thread_default (daemon_context);
  g_object_unref (daemon_side);
  return id;
}

EMSCRIPTEN_KEEPALIVE int
broadway_wasm_daemon_client_write (int id, const guint8 *data, int len)
{
  int res;

  if (id < 0 || id >= MAX_CLIENTS || !clients[id].used || clients[id].to_daemon < 0)
    return -EBADF;

  daemon_client_scan (&clients[id], data, len);
  res = write_all (clients[id].to_daemon, data, len);
  broadway_wasm_pump_daemon ();
  return res;
}

EMSCRIPTEN_KEEPALIVE int
broadway_wasm_daemon_client_read (int id, guint8 *data, int max)
{
  ssize_t res;

  if (id < 0 || id >= MAX_CLIENTS || !clients[id].used)
    return -EBADF;

  res = read (clients[id].from_daemon, data, max);
  if (res < 0)
    return (errno == EAGAIN || errno == EWOULDBLOCK) ? 0 : -errno;
  if (res == 0)
    return -EPIPE;
  return res;
}

/* The client module exited: end of stream makes broadwayd destroy its
 * windows, exactly as when a client process dies. */
EMSCRIPTEN_KEEPALIVE void
broadway_wasm_daemon_client_close (int id)
{
  if (id < 0 || id >= MAX_CLIENTS || !clients[id].used)
    return;

  if (clients[id].to_daemon >= 0)
    close (clients[id].to_daemon);
  clients[id].to_daemon = -1;
  broadway_wasm_pump_daemon ();
  broadway_wasm_pump_daemon ();
  close (clients[id].from_daemon);
  clients[id].used = FALSE;
}

#endif /* DAEMON */
