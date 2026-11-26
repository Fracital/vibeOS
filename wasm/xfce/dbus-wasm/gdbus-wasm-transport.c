/* vibeOS wasm32 D-Bus transport, client side and byte pump.
 *
 * Linked into every wasm module that talks D-Bus, together with the
 * patched GLib gio/gdbusaddress.c that calls _g_dbus_wasm_transport_connect
 * for `wasm:bus=NAME` addresses. Everything above the byte stream (SASL
 * authentication, message marshalling, Hello, routing) is unmodified GDBus.
 *
 * Pipes are used because Emscripten's PIPEFS supports blocking poll () from
 * pthreads, which is what GUnixInputStream and the GDBus worker need. The
 * module must run main () off the browser thread (-sPROXY_TO_PTHREAD), so
 * that the browser thread stays free to service those proxied syscalls and
 * to run the JS side of the bridge. */
#include "gdbus-wasm-transport.h"

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <string.h>
#include <unistd.h>

#include <emscripten.h>
#include <emscripten/threading.h>
#include <gio/gunixinputstream.h>
#include <gio/gunixoutputstream.h>

#define PUMP_CHUNK 65536

typedef struct {
	int id;
	int fd;
} PumpEntry;

static pthread_once_t pump_once = PTHREAD_ONCE_INIT;
static int pump_control[2] = { -1, -1 };
static int next_bridge_id = 1;

static GMutex local_lock;
static gchar *local_bus_name;
static GDBusWasmLocalAccept local_bus_accept;

GIOStream *
gdbus_wasm_stream_new (int read_fd,
                       int write_fd)
{
	GInputStream *in;
	GOutputStream *out;
	GIOStream *stream;

	in = g_unix_input_stream_new (read_fd, TRUE);
	out = g_unix_output_stream_new (write_fd, TRUE);
	stream = g_simple_io_stream_new (in, out);
	g_object_unref (in);
	g_object_unref (out);
	return stream;
}

/* The system bus's FD-capable stream uses one ordered output path for
 * authentication, ordinary bytes and FD-bearing messages. Sending an
 * ancillary frame beside the old pipe pump could overtake BEGIN or a call.
 * Input is still a pipe: this port accepts FD calls at the JS service and
 * does not send FD lists back to WASM peers. */
typedef struct {
	GOutputStream parent;
	int id;
} GDBusWasmSystemOutput;
typedef GOutputStreamClass GDBusWasmSystemOutputClass;
G_DEFINE_TYPE (GDBusWasmSystemOutput, gdbus_wasm_system_output, G_TYPE_OUTPUT_STREAM)

static gssize
system_output_write (GOutputStream *out, const void *buffer, gsize count,
                     GCancellable *cancellable, GError **error)
{
	GDBusWasmSystemOutput *self = (GDBusWasmSystemOutput *)out;
	if (g_cancellable_set_error_if_cancelled (cancellable, error))
		return -1;
	MAIN_THREAD_EM_ASM ({
		Module.dbusWasm.output($0, HEAPU8.slice($1, $1 + $2));
	}, self->id, buffer, count);
	return count;
}

static gboolean
system_output_close (GOutputStream *out, GCancellable *cancellable, GError **error)
{
	GDBusWasmSystemOutput *self = (GDBusWasmSystemOutput *)out;
	(void)cancellable;
	(void)error;
	MAIN_THREAD_EM_ASM ({
		Module.dbusWasm.eof($0);
	}, self->id);
	return TRUE;
}

static void
gdbus_wasm_system_output_class_init (GDBusWasmSystemOutputClass *klass)
{
	klass->write_fn = system_output_write;
	klass->close_fn = system_output_close;
}

static void
gdbus_wasm_system_output_init (GDBusWasmSystemOutput *self)
{
	self->id = 0;
}

static GIOStream *
system_stream_new (int read_fd, int id)
{
	GInputStream *in = g_unix_input_stream_new (read_fd, TRUE);
	GDBusWasmSystemOutput *out = g_object_new (gdbus_wasm_system_output_get_type (), NULL);
	GIOStream *stream;
	out->id = id;
	stream = g_simple_io_stream_new (in, G_OUTPUT_STREAM (out));
	g_object_set_data (G_OBJECT (stream), "vibeos-system-fd", GINT_TO_POINTER (id));
	g_object_unref (in);
	g_object_unref (out);
	return stream;
}

/* Called by the pinned GLib writer while the GUnixFDList still owns the
 * local duplicated descriptors. The trusted process bridge must retain
 * the actual guest open descriptions before this callback returns. */
gboolean
_g_dbus_wasm_send_fds (GIOStream *stream, const guchar *bytes, gsize length,
                       const gint *fds, gint count, GError **error)
{
	int id = GPOINTER_TO_INT (g_object_get_data (G_OBJECT (stream), "vibeos-system-fd"));
	int rc;
	if (id == 0 || count <= 0 || count > 16) {
		g_set_error_literal (error, G_IO_ERROR, G_IO_ERROR_INVALID_ARGUMENT,
		                     "Invalid wasm D-Bus FD list");
		return FALSE;
	}
	rc = MAIN_THREAD_EM_ASM_INT ({
		return Module.dbusWasm.outputWithFds(
			$0, HEAPU8.slice($1, $1 + $2),
			Array.from(HEAP32.subarray($3 >> 2, ($3 >> 2) + $4)));
	}, id, bytes, length, fds, count);
	if (rc != 0) {
		g_set_error_literal (error, G_IO_ERROR, G_IO_ERROR_FAILED,
		                     "Guest FD export rejected");
		return FALSE;
	}
	return TRUE;
}

static void
pump_deliver (int id,
              const guint8 *buf,
              int len)
{
	MAIN_THREAD_EM_ASM ({
		Module.dbusWasm.output($0, HEAPU8.slice($1, $1 + $2));
	}, id, buf, len);
}

static void
pump_eof (int id)
{
	MAIN_THREAD_EM_ASM ({
		Module.dbusWasm.eof($0);
	}, id);
}

/* one thread per module forwards every bridged pipe to the JS host */
static void *
pump_main (void *data)
{
	struct pollfd *fds;
	int *ids;
	int n = 1;
	int cap = 16;
	guint8 *buf;

	fds = g_new0 (struct pollfd, cap);
	ids = g_new0 (int, cap);
	buf = g_malloc (PUMP_CHUNK);
	fds[0].fd = pump_control[0];
	fds[0].events = POLLIN;

	for (;;) {
		int i;

		for (i = 0; i < n; i++)
			fds[i].revents = 0;
		if (poll (fds, n, -1) < 0) {
			if (errno == EINTR)
				continue;
			g_error ("wasm D-Bus pump: poll failed: %s", g_strerror (errno));
		}

		for (i = n - 1; i >= 1; i--) {
			gssize r;

			if (!(fds[i].revents & (POLLIN | POLLHUP | POLLERR)))
				continue;
			r = read (fds[i].fd, buf, PUMP_CHUNK);
			if (r > 0) {
				pump_deliver (ids[i], buf, (int) r);
				continue;
			}
			if (r < 0 && (errno == EAGAIN || errno == EINTR))
				continue;
			pump_eof (ids[i]);
			close (fds[i].fd);
			fds[i] = fds[n - 1];
			ids[i] = ids[n - 1];
			n--;
		}

		if (fds[0].revents & POLLIN) {
			PumpEntry entry;

			while (read (pump_control[0], &entry, sizeof entry) == sizeof entry) {
				if (n == cap) {
					cap *= 2;
					fds = g_renew (struct pollfd, fds, cap);
					ids = g_renew (int, ids, cap);
				}
				fds[n].fd = entry.fd;
				fds[n].events = POLLIN;
				fds[n].revents = 0;
				ids[n] = entry.id;
				n++;
			}
		}
	}
	return NULL;
}

static void
pump_start (void)
{
	pthread_t thread;

	if (pipe2 (pump_control, O_CLOEXEC) != 0)
		g_error ("wasm D-Bus pump: pipe failed: %s", g_strerror (errno));
	fcntl (pump_control[0], F_SETFL, O_NONBLOCK);
	if (pthread_create (&thread, NULL, pump_main, NULL) != 0)
		g_error ("wasm D-Bus pump: cannot start thread");
	pthread_detach (thread);
}

void
gdbus_wasm_pump_add (int id,
                     int out_fd)
{
	PumpEntry entry = { id, out_fd };

	pthread_once (&pump_once, pump_start);
	if (write (pump_control[1], &entry, sizeof entry) != sizeof entry)
		g_error ("wasm D-Bus pump: control write failed: %s", g_strerror (errno));
}

void
gdbus_wasm_register_local_bus (const gchar *bus,
                               GDBusWasmLocalAccept accept)
{
	g_mutex_lock (&local_lock);
	g_free (local_bus_name);
	local_bus_name = g_strdup (bus);
	local_bus_accept = accept;
	g_mutex_unlock (&local_lock);
}

static GDBusWasmLocalAccept
lookup_local_bus (const gchar *bus)
{
	GDBusWasmLocalAccept accept = NULL;

	g_mutex_lock (&local_lock);
	if (local_bus_name != NULL && g_strcmp0 (local_bus_name, bus) == 0)
		accept = local_bus_accept;
	g_mutex_unlock (&local_lock);
	return accept;
}

GIOStream *
_g_dbus_wasm_transport_connect (const gchar *bus,
                                GCancellable *cancellable,
                                GError **error)
{
	int to_bus[2];
	int from_bus[2];
	GDBusWasmLocalAccept accept;
	int id;
	int rc;

	if (g_cancellable_set_error_if_cancelled (cancellable, error))
		return NULL;
	if (pipe2 (to_bus, O_CLOEXEC) != 0) {
		g_set_error (error, G_IO_ERROR, g_io_error_from_errno (errno),
		             "wasm D-Bus transport: pipe: %s", g_strerror (errno));
		return NULL;
	}
	if (pipe2 (from_bus, O_CLOEXEC) != 0) {
		int saved = errno;

		close (to_bus[0]);
		close (to_bus[1]);
		g_set_error (error, G_IO_ERROR, g_io_error_from_errno (saved),
		             "wasm D-Bus transport: pipe: %s", g_strerror (saved));
		return NULL;
	}

	accept = lookup_local_bus (bus);
	if (accept != NULL) {
		accept (to_bus[0], from_bus[1]);
		return gdbus_wasm_stream_new (from_bus[0], to_bus[1]);
	}

	/* another module owns the bus: the JS host writes its bytes into
	 * from_bus[1] and the pump sends ours from to_bus[0] */
	id = g_atomic_int_add (&next_bridge_id, 1);
	rc = MAIN_THREAD_EM_ASM_INT ({
		if (!Module.dbusWasm)
			return -1;
		return Module.dbusWasm.connect(UTF8ToString($0), $1, $2);
	}, bus, id, from_bus[1]);
	if (rc != 0) {
		close (to_bus[0]);
		close (to_bus[1]);
		close (from_bus[0]);
		close (from_bus[1]);
		g_set_error (error, G_IO_ERROR, G_IO_ERROR_CONNECTION_REFUSED,
		             "No wasm D-Bus bus named “%s” is running", bus);
		return NULL;
	}
	if (g_strcmp0 (bus, "system") == 0 && MAIN_THREAD_EM_ASM_INT ({
		return typeof Module.dbusWasm.outputWithFds === 'function';
	})) {
		close (to_bus[0]);
		close (to_bus[1]);
		return system_stream_new (from_bus[0], id);
	}
	gdbus_wasm_pump_add (id, to_bus[0]);
	return gdbus_wasm_stream_new (from_bus[0], to_bus[1]);
}

/* JS host helpers, called on the browser thread with bytes from a port */
EMSCRIPTEN_KEEPALIVE int
gdbus_wasm_fd_write (int fd,
                     const void *buf,
                     int len)
{
	const guint8 *p = buf;

	while (len > 0) {
		gssize w = write (fd, p, len);

		if (w < 0) {
			if (errno == EINTR)
				continue;
			return -errno;
		}
		p += w;
		len -= (int) w;
	}
	return 0;
}

EMSCRIPTEN_KEEPALIVE int
gdbus_wasm_fd_close (int fd)
{
	return close (fd) == 0 ? 0 : -errno;
}

/* deliver a signal the way a process manager would (SIGTERM for a clean stop) */
EMSCRIPTEN_KEEPALIVE int
gdbus_wasm_raise (int sig)
{
	return raise (sig);
}
