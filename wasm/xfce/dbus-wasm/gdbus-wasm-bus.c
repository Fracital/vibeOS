/* vibeOS wasm32 D-Bus message bus process.
 *
 * Runs GLib 2.86.0's own message bus (GDBusDaemon, gio/gdbusdaemon.c, the
 * same code that serves `gdbus-daemon` sessions on Windows) on its own
 * GMainContext. Name ownership, NameOwnerChanged, match rules, unicast
 * routing and signal broadcast are all upstream code. This file only feeds
 * it connections: from clients in this module through local pipes, and from
 * other wasm modules through the JS host (gdbus_wasm_bus_accept).
 *
 * Usage (module argv): gdbus-wasm-bus [BUS_NAME [--self-test]]
 * BUS_NAME defaults to session. --self-test connects one GDBus client from a
 * thread of this module through the local (same-module) transport path. */
#include "gdbus-wasm-transport.h"

#include <errno.h>
#include <fcntl.h>
#include <unistd.h>

#include <emscripten.h>
#include <emscripten/threading.h>
#include <glib-unix.h>

/* private GLib API from gio/gdbusdaemon.h (patched copy) */
typedef struct _GDBusDaemon GDBusDaemon;
GDBusDaemon *_g_dbus_daemon_new (const char *address,
                                 GCancellable *cancellable,
                                 GError **error);
const char *_g_dbus_daemon_get_address (GDBusDaemon *daemon);
void _g_dbus_daemon_wasm_add_stream (GDBusDaemon *daemon,
                                     GIOStream *stream);
GRecMutex *_g_dbus_daemon_wasm_get_lock (void);

static GDBusDaemon *bus_daemon;
static int bus_control[2] = { -1, -1 };

/* any thread: hand a connected pipe pair to the bus thread */
static void
bus_accept_fds (int read_fd,
                int write_fd)
{
	int pair[2] = { read_fd, write_fd };

	if (write (bus_control[1], pair, sizeof pair) != sizeof pair)
		g_error ("wasm bus: control write failed: %s", g_strerror (errno));
}

static gboolean
bus_control_ready (gint fd,
                   GIOCondition condition,
                   gpointer user_data)
{
	int pair[2];

	while (read (fd, pair, sizeof pair) == sizeof pair) {
		GIOStream *stream = gdbus_wasm_stream_new (pair[0], pair[1]);

		_g_dbus_daemon_wasm_add_stream (bus_daemon, stream);
		g_object_unref (stream);
	}
	return G_SOURCE_CONTINUE;
}

/* browser thread: the JS host got a MessagePort for this bus. Returns the
 * fd the host writes incoming bytes to; outgoing bytes reach the host
 * through the pump as bridge id. */
EMSCRIPTEN_KEEPALIVE int
gdbus_wasm_bus_accept (int id)
{
	int to_bus[2];
	int from_bus[2];

	if (bus_daemon == NULL)
		return -ENOTCONN;
	if (pipe2 (to_bus, O_CLOEXEC) != 0)
		return -errno;
	if (pipe2 (from_bus, O_CLOEXEC) != 0) {
		int saved = errno;

		close (to_bus[0]);
		close (to_bus[1]);
		return -saved;
	}
	bus_accept_fds (to_bus[0], from_bus[1]);
	gdbus_wasm_pump_add (id, from_bus[0]);
	return to_bus[1];
}

/* the bus thread owns the daemon lock except while it waits for events, so
 * the router in the GDBus worker thread never sees the tables mid-change */
static gint
unlocked_poll (GPollFD *fds,
               guint nfds,
               gint timeout)
{
	GRecMutex *lock = _g_dbus_daemon_wasm_get_lock ();
	gint result;

	g_rec_mutex_unlock (lock);
	result = g_poll (fds, nfds, timeout);
	g_rec_mutex_lock (lock);
	return result;
}

/* a client in the bus's own module: the `wasm:` address resolves to local
 * pipes without the JS host. Runs in its own thread because a synchronous
 * GDBus call must not block the bus thread that answers it. */
static gpointer
self_test (gpointer data)
{
	const gchar *name = data;
	gchar *address = g_strdup_printf ("wasm:bus=%s", name);
	GDBusConnection *connection;
	GVariant *id;
	GVariant *names;
	GError *error = NULL;
	gchar *joined;
	const gchar **list;
	const gchar *bus_id;

	connection = g_dbus_connection_new_for_address_sync (address,
	                                                     G_DBUS_CONNECTION_FLAGS_AUTHENTICATION_CLIENT |
	                                                     G_DBUS_CONNECTION_FLAGS_MESSAGE_BUS_CONNECTION,
	                                                     NULL, NULL, &error);
	if (connection == NULL) {
		g_print ("SELFTEST FAIL connect: %s\n", error->message);
		return NULL;
	}
	id = g_dbus_connection_call_sync (connection, "org.freedesktop.DBus", "/org/freedesktop/DBus",
	                                  "org.freedesktop.DBus", "GetId", NULL, G_VARIANT_TYPE ("(s)"),
	                                  G_DBUS_CALL_FLAGS_NONE, -1, NULL, &error);
	names = id ? g_dbus_connection_call_sync (connection, "org.freedesktop.DBus", "/org/freedesktop/DBus",
	                                          "org.freedesktop.DBus", "ListNames", NULL, G_VARIANT_TYPE ("(as)"),
	                                          G_DBUS_CALL_FLAGS_NONE, -1, NULL, &error)
	           : NULL;
	if (names == NULL) {
		g_print ("SELFTEST FAIL call: %s\n", error->message);
		return NULL;
	}
	g_variant_get (id, "(&s)", &bus_id);
	g_variant_get (names, "(^a&s)", &list);
	joined = g_strjoinv (" ", (gchar **) list);
	g_print ("SELFTEST PASS in-process client %s on %s, bus id %s, names [%s]\n",
	         g_dbus_connection_get_unique_name (connection), address,
	         bus_id, joined);
	g_free (joined);
	g_free (list);
	g_variant_unref (names);
	g_variant_unref (id);
	g_dbus_connection_close_sync (connection, NULL, NULL);
	g_object_unref (connection);
	return NULL;
}

static void
on_idle_timeout (GDBusDaemon *daemon,
                 gpointer user_data)
{
	/* the Windows gdbus-daemon exits here; a desktop session bus stays up */
}

int
main (int argc,
      char **argv)
{
	const char *name = argc > 1 ? argv[1] : "session";
	gchar *address;
	GMainLoop *loop;
	GError *error = NULL;

	g_rec_mutex_lock (_g_dbus_daemon_wasm_get_lock ());
	g_main_context_set_poll_func (NULL, unlocked_poll);
	address = g_strdup_printf ("wasm:bus=%s", name);
	bus_daemon = _g_dbus_daemon_new (address, NULL, &error);
	if (bus_daemon == NULL) {
		g_printerr ("gdbus-wasm-bus: %s\n", error->message);
		return 1;
	}
	g_signal_connect (bus_daemon, "idle-timeout", G_CALLBACK (on_idle_timeout), NULL);

	if (pipe2 (bus_control, O_CLOEXEC) != 0) {
		g_printerr ("gdbus-wasm-bus: pipe: %s\n", g_strerror (errno));
		return 1;
	}
	fcntl (bus_control[0], F_SETFL, O_NONBLOCK);
	g_unix_fd_add (bus_control[0], G_IO_IN, bus_control_ready, NULL);
	gdbus_wasm_register_local_bus (name, bus_accept_fds);

	loop = g_main_loop_new (NULL, FALSE);
	g_print ("gdbus-wasm-bus: GDBusDaemon (GLib %u.%u.%u) serving %s\n",
	         glib_major_version, glib_minor_version, glib_micro_version,
	         _g_dbus_daemon_get_address (bus_daemon));
	MAIN_THREAD_EM_ASM ({
		if (Module.dbusWasm)
			Module.dbusWasm.busReady(UTF8ToString($0));
	}, name);
	if (argc > 2 && g_strcmp0 (argv[2], "--self-test") == 0)
		g_thread_unref (g_thread_new ("self-test", self_test, (gpointer) name));
	g_main_loop_run (loop);
	return 0;
}
