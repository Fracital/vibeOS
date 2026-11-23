/*
 * vibeOS: an Xtrans transport for WebAssembly processes ("wasm").
 *
 * Added to upstream xtrans 1.6.0 by wasm/xfce/session-wasm/patches/
 * xtrans-1.6.0-wasm.patch, which includes this file from transport.c when
 * WASMCONN is defined and lists it in the Xtransports[] table. libICE (and
 * through it libSM, the X Session Management Protocol) uses it unchanged:
 * every connection is an ordinary Xtrans connection with a pollable file
 * descriptor, so IceConnectionNumber (), IceListenForConnections (),
 * IceAcceptConnection () and the GLib I/O watches of xfce4-session and
 * XfceSMClient work as on Unix.
 *
 * A wasm process (one Emscripten module instance) has no sockets that reach
 * another process. This transport plays the role of the Unix domain socket
 * transport ("local"/"unix"): a listener is a name in /tmp/.ICE-wasm/, the
 * network id is "wasm/HOST:/tmp/.ICE-wasm/NAME", and the address family is
 * AF_UNIX, so libICE treats it as a local connection exactly as it treats a
 * Unix socket (host based checks, IceTransIsLocal, network id strings).
 *
 * Connections:
 *  - Inside one module (both ends in the same process, different threads)
 *    a connection is two pipes, one per direction.
 *  - Between modules the host (the page that runs every process, see
 *    wasm/xfce/session-wasm/www/proc-kernel.mjs) routes bytes. This side
 *    keeps one pipe per connection for incoming bytes, which the host
 *    fills through the process inbox (vibeos-proc.c), and hands outgoing
 *    bytes to Module.iceWasm.send (). A listener is a pipe that carries one
 *    32-bit connection id per pending connection, so it becomes readable
 *    exactly when accept () would not block.
 *
 * Module.iceWasm (provided by the process runtime) has:
 *   listen (path, notifyFd) -> 0 | -1     unlisten (path)
 *   connect (path, inFd) -> id > 0 | -1   accepted (id, inFd)
 *   send (id, Uint8Array)                 close (id)
 * Without it only connections inside the module are possible.
 *
 * Pipes in Emscripten never block on read, while ICE expects a blocking
 * stream (it reads whole messages in a loop), so Read waits for data: on the
 * module's main runtime thread with emscripten_futex_wait (which returns as
 * soon as another thread proxies work to it, and the inbox pump delivers
 * bytes through exactly such proxied writes), elsewhere with poll ().
 */

#include <emscripten.h>
#include <emscripten/threading.h>
#include <poll.h>
#include <pthread.h>
#include <sys/random.h>
#include <sys/un.h>
#include <sys/ioctl.h>
#include <fcntl.h>
#include <unistd.h>

#define WASM_ICE_DIR "/tmp/.ICE-wasm/"

typedef struct _WasmPending {
    struct _WasmPending *next;
    int id;
    int read_fd;
    int write_fd;
} WasmPending;

typedef struct _WasmListener {
    struct _WasmListener *next;
    char path[sizeof (((struct sockaddr_un *) 0)->sun_path)];
    int notify_read;
    int notify_write;
    int remote;
    WasmPending *pending;
} WasmListener;

/* ciptr->priv of a connection */
typedef struct {
    int write_fd;	/* peer's pipe in this module, or -1 */
    int remote_id;	/* host connection id, or 0 */
    WasmListener *listener;	/* set on listeners only */
} WasmConn;

static pthread_mutex_t wasm_lock = PTHREAD_MUTEX_INITIALIZER;
static WasmListener *wasm_listeners;
static int wasm_next_local_id;
static _Atomic unsigned int wasm_wait_word;

static int
TRANS(WasmPipe) (int fds[2])
{
    return pipe2 (fds, O_CLOEXEC);
}

static void
TRANS(WasmCloseFd) (int *fd)
{
    if (*fd >= 0)
	close (*fd);
    *fd = -1;
}

/* Normalizes a port to the listener path: absolute, or a name in the ICE
 * directory. Returns 0 if it does not fit in sun_path. */
static int
TRANS(WasmPath) (const char *port, char *path, size_t size)
{
    int n;

    if (port && port[0] == '/')
	n = snprintf (path, size, "%s", port);
    else
	n = snprintf (path, size, "%s%s", WASM_ICE_DIR, port ? port : "");
    return n > 0 && (size_t) n < size;
}

static WasmListener *
TRANS(WasmFindLocked) (const char *path)
{
    for (WasmListener *l = wasm_listeners; l != NULL; l = l->next)
	if (strcmp (l->path, path) == 0)
	    return l;
    return NULL;
}

static int
TRANS(WasmSetAddr) (char **addr, int *len, const char *path)
{
    struct sockaddr_un *sun = calloc (1, sizeof (struct sockaddr_un));

    if (sun == NULL)
	return -1;
    sun->sun_family = AF_UNIX;
    snprintf (sun->sun_path, sizeof (sun->sun_path), "%s", path);
    *addr = (char *) sun;
    *len = sizeof (struct sockaddr_un);
    return 0;
}

static XtransConnInfo
TRANS(WasmNewConnInfo) (void)
{
    XtransConnInfo ciptr = calloc (1, sizeof (struct _XtransConnInfo));
    WasmConn *conn = calloc (1, sizeof (WasmConn));

    if (ciptr == NULL || conn == NULL)
    {
	free (ciptr);
	free (conn);
	return NULL;
    }
    conn->write_fd = -1;
    ciptr->priv = (char *) conn;
    ciptr->fd = -1;
    ciptr->family = AF_UNIX;
    ciptr->index = 0;
    return ciptr;
}

static int TRANS(WasmClose) (XtransConnInfo ciptr);

/* Frees a connection that has not been returned to Xtrans yet. */
static void
TRANS(WasmDiscard) (XtransConnInfo ciptr)
{
    TRANS(WasmClose) (ciptr);
    TRANS(FreeConnInfo) (ciptr);
}

/* Blocks until fd is readable (or hung up). */
static void
TRANS(WasmWaitReadable) (int fd)
{
    struct pollfd pfd = { fd, POLLIN, 0 };

    if (!emscripten_is_main_runtime_thread ())
    {
	while (poll (&pfd, 1, -1) < 0 && errno == EINTR)
	    ;
	return;
    }
    for (;;)
    {
	pfd.revents = 0;
	if (poll (&pfd, 1, 0) != 0)
	    return;
	/* returns early when another thread proxies a call to this one */
	emscripten_futex_wait ((void *) &wasm_wait_word, wasm_wait_word, 50);
    }
}

static int
TRANS(WasmWriteAll) (int fd, const char *buf, int size)
{
    int done = 0;

    while (done < size)
    {
	ssize_t n = write (fd, buf + done, size - done);

	if (n < 0)
	{
	    if (errno == EINTR)
		continue;
	    if (errno == EAGAIN)
	    {
		struct pollfd pfd = { fd, POLLOUT, 0 };
		poll (&pfd, 1, 10);
		continue;
	    }
	    return done > 0 ? done : -1;
	}
	done += (int) n;
    }
    return done;
}

#ifdef TRANS_CLIENT

static XtransConnInfo
TRANS(WasmOpenCOTSClient) (Xtransport *thistrans, const char *protocol,
			   const char *host, const char *port)
{
    prmsg (2, "WasmOpenCOTSClient(%s,%s,%s)\n", protocol, host, port);
    return TRANS(WasmNewConnInfo) ();
}

#endif /* TRANS_CLIENT */

#ifdef TRANS_SERVER

static const char *wasm_nolisten[] = { NULL };

static XtransConnInfo
TRANS(WasmOpenCOTSServer) (Xtransport *thistrans, const char *protocol,
			   const char *host, const char *port)
{
    prmsg (2, "WasmOpenCOTSServer(%s,%s,%s)\n", protocol, host, port);
    return TRANS(WasmNewConnInfo) ();
}

#endif /* TRANS_SERVER */

static int
TRANS(WasmSetOption) (XtransConnInfo ciptr, int option, int arg)
{
    /* TRANS(SetOption) in Xtrans.c handles every option with fcntl () */
    return 0;
}

#ifdef TRANS_SERVER

static int
TRANS(WasmCreateListener) (XtransConnInfo ciptr, const char *port,
			   unsigned int flags)
{
    WasmConn *conn = (WasmConn *) ciptr->priv;
    WasmListener *listener;
    char name[40];
    int fds[2];
    int rc;

    listener = calloc (1, sizeof (WasmListener));
    if (listener == NULL)
	return TRANS_CREATE_LISTENER_FAILED;

    if (port == NULL || *port == '\0')
    {
	unsigned char random[12];

	/* every module reports the same getpid (), so names are random */
	if (getentropy (random, sizeof random) != 0)
	{
	    free (listener);
	    return TRANS_CREATE_LISTENER_FAILED;
	}
	for (unsigned int i = 0; i < sizeof random; i++)
	    snprintf (name + 2 * i, 3, "%02x", random[i]);
	port = name;
    }
    if (!TRANS(WasmPath) (port, listener->path, sizeof listener->path))
    {
	free (listener);
	return TRANS_CREATE_LISTENER_FAILED;
    }

    pthread_mutex_lock (&wasm_lock);
    if (TRANS(WasmFindLocked) (listener->path) != NULL)
    {
	pthread_mutex_unlock (&wasm_lock);
	free (listener);
	return TRANS_ADDR_IN_USE;
    }
    if (TRANS(WasmPipe) (fds) != 0)
    {
	pthread_mutex_unlock (&wasm_lock);
	free (listener);
	return TRANS_CREATE_LISTENER_FAILED;
    }
    listener->notify_read = fds[0];
    listener->notify_write = fds[1];

    rc = MAIN_THREAD_EM_ASM_INT ({
	if (!Module.iceWasm)
	    return 1;
	return Module.iceWasm.listen (UTF8ToString ($0), $1);
    }, listener->path, listener->notify_write);
    if (rc < 0)
    {
	pthread_mutex_unlock (&wasm_lock);
	close (fds[0]);
	close (fds[1]);
	free (listener);
	return TRANS_ADDR_IN_USE;
    }
    listener->remote = rc == 0;
    listener->next = wasm_listeners;
    wasm_listeners = listener;
    pthread_mutex_unlock (&wasm_lock);

    if (TRANS(WasmSetAddr) (&ciptr->addr, &ciptr->addrlen, listener->path) != 0)
	return TRANS_CREATE_LISTENER_FAILED;
    ciptr->fd = listener->notify_read;
    conn->listener = listener;
    prmsg (2, "WasmCreateListener: %s on fd %d\n", listener->path, ciptr->fd);
    return 0;
}

static XtransConnInfo
TRANS(WasmAccept) (XtransConnInfo ciptr, int *status)
{
    WasmConn *lconn = (WasmConn *) ciptr->priv;
    WasmListener *listener = lconn->listener;
    XtransConnInfo newciptr;
    WasmConn *conn;
    int32_t id;
    ssize_t n;

    if (listener == NULL)
    {
	*status = TRANS_ACCEPT_MISC_ERROR;
	return NULL;
    }

    for (;;)
    {
	n = read (listener->notify_read, &id, sizeof id);
	if (n == sizeof id)
	    break;
	if (n < 0 && (errno == EAGAIN || errno == EINTR))
	{
	    TRANS(WasmWaitReadable) (listener->notify_read);
	    continue;
	}
	*status = TRANS_ACCEPT_FAILED;
	return NULL;
    }

    if ((newciptr = TRANS(WasmNewConnInfo) ()) == NULL)
    {
	*status = TRANS_ACCEPT_BAD_MALLOC;
	return NULL;
    }
    conn = (WasmConn *) newciptr->priv;

    if (id < 0)
    {
	/* a connection from another thread of this module */
	WasmPending **link, *pending = NULL;

	pthread_mutex_lock (&wasm_lock);
	for (link = &listener->pending; *link != NULL; link = &(*link)->next)
	    if ((*link)->id == id)
	    {
		pending = *link;
		*link = pending->next;
		break;
	    }
	pthread_mutex_unlock (&wasm_lock);
	if (pending == NULL)
	{
	    TRANS(WasmDiscard) (newciptr);
	    *status = TRANS_ACCEPT_FAILED;
	    return NULL;
	}
	newciptr->fd = pending->read_fd;
	conn->write_fd = pending->write_fd;
	free (pending);
    }
    else
    {
	/* a connection from another module, routed by the host */
	int fds[2];

	if (TRANS(WasmPipe) (fds) != 0)
	{
	    TRANS(WasmDiscard) (newciptr);
	    *status = TRANS_ACCEPT_FAILED;
	    return NULL;
	}
	newciptr->fd = fds[0];
	conn->write_fd = -1;
	conn->remote_id = id;
	MAIN_THREAD_EM_ASM ({
	    Module.iceWasm.accepted ($0, $1);
	}, id, fds[1]);
    }

    if (TRANS(WasmSetAddr) (&newciptr->addr, &newciptr->addrlen, listener->path) != 0
	|| TRANS(WasmSetAddr) (&newciptr->peeraddr, &newciptr->peeraddrlen, "") != 0)
    {
	TRANS(WasmDiscard) (newciptr);
	*status = TRANS_ACCEPT_BAD_MALLOC;
	return NULL;
    }

    prmsg (2, "WasmAccept: connection %d on fd %d\n", id, newciptr->fd);
    *status = 0;
    return newciptr;
}

#endif /* TRANS_SERVER */

#ifdef TRANS_CLIENT

static int
TRANS(WasmConnect) (XtransConnInfo ciptr, const char *host, const char *port)
{
    WasmConn *conn = (WasmConn *) ciptr->priv;
    char path[sizeof (((struct sockaddr_un *) 0)->sun_path)];
    char hostname[256];
    WasmListener *listener;

    prmsg (2, "WasmConnect(%s,%s)\n", host ? host : "", port);

    /* like a Unix socket, the transport only reaches this machine */
    if (host && *host && strcmp (host, "localhost") != 0
	&& (gethostname (hostname, sizeof hostname) != 0 || strcmp (host, hostname) != 0))
    {
	prmsg (1, "WasmConnect: %s is not this host\n", host);
	return TRANS_CONNECT_FAILED;
    }
    if (!TRANS(WasmPath) (port, path, sizeof path))
	return TRANS_CONNECT_FAILED;

    pthread_mutex_lock (&wasm_lock);
    listener = TRANS(WasmFindLocked) (path);
    if (listener != NULL)
    {
	WasmPending *pending = calloc (1, sizeof (WasmPending));
	int to_server[2], to_client[2];
	int32_t id;

	if (pending == NULL || TRANS(WasmPipe) (to_server) != 0)
	{
	    pthread_mutex_unlock (&wasm_lock);
	    free (pending);
	    return TRANS_CONNECT_FAILED;
	}
	if (TRANS(WasmPipe) (to_client) != 0)
	{
	    pthread_mutex_unlock (&wasm_lock);
	    close (to_server[0]);
	    close (to_server[1]);
	    free (pending);
	    return TRANS_CONNECT_FAILED;
	}
	id = -(++wasm_next_local_id);
	pending->id = id;
	pending->read_fd = to_server[0];
	pending->write_fd = to_client[1];
	pending->next = listener->pending;
	listener->pending = pending;
	if (write (listener->notify_write, &id, sizeof id) != sizeof id)
	{
	    listener->pending = pending->next;
	    pthread_mutex_unlock (&wasm_lock);
	    close (to_server[0]);
	    close (to_server[1]);
	    close (to_client[0]);
	    close (to_client[1]);
	    free (pending);
	    return TRANS_CONNECT_FAILED;
	}
	pthread_mutex_unlock (&wasm_lock);
	ciptr->fd = to_client[0];
	conn->write_fd = to_server[1];
    }
    else
    {
	int fds[2];
	int id;

	pthread_mutex_unlock (&wasm_lock);
	if (TRANS(WasmPipe) (fds) != 0)
	    return TRANS_CONNECT_FAILED;
	id = MAIN_THREAD_EM_ASM_INT ({
	    if (!Module.iceWasm)
		return -1;
	    return Module.iceWasm.connect (UTF8ToString ($0), $1);
	}, path, fds[1]);
	if (id <= 0)
	{
	    close (fds[0]);
	    close (fds[1]);
	    prmsg (1, "WasmConnect: no listener %s\n", path);
	    return TRANS_CONNECT_FAILED;
	}
	ciptr->fd = fds[0];
	conn->remote_id = id;
    }

    if (TRANS(WasmSetAddr) (&ciptr->addr, &ciptr->addrlen, "") != 0
	|| TRANS(WasmSetAddr) (&ciptr->peeraddr, &ciptr->peeraddrlen, path) != 0)
	return TRANS_CONNECT_FAILED;
    return 0;
}

#endif /* TRANS_CLIENT */

static int
TRANS(WasmBytesReadable) (XtransConnInfo ciptr, BytesReadable_t *pend)
{
    int n = 0;

    if (ioctl (ciptr->fd, FIONREAD, &n) != 0)
    {
	struct pollfd pfd = { ciptr->fd, POLLIN, 0 };
	n = poll (&pfd, 1, 0) > 0 ? 1 : 0;
    }
    *pend = n;
    return 0;
}

static int
TRANS(WasmRead) (XtransConnInfo ciptr, char *buf, int size)
{
    for (;;)
    {
	ssize_t n = read (ciptr->fd, buf, size);

	if (n >= 0)
	    return (int) n;
	if (errno == EINTR)
	    continue;
	if (errno != EAGAIN)
	    return -1;
	TRANS(WasmWaitReadable) (ciptr->fd);
    }
}

static int
TRANS(WasmWrite) (XtransConnInfo ciptr, const char *buf, int size)
{
    WasmConn *conn = (WasmConn *) ciptr->priv;

    if (conn->write_fd >= 0)
	return TRANS(WasmWriteAll) (conn->write_fd, buf, size);
    if (conn->remote_id > 0)
    {
	MAIN_THREAD_EM_ASM ({
	    Module.iceWasm.send ($0, HEAPU8.slice ($1, $1 + $2));
	}, conn->remote_id, buf, size);
	return size;
    }
    errno = EPIPE;
    return -1;
}

static int
TRANS(WasmReadv) (XtransConnInfo ciptr, struct iovec *iov, int iovcnt)
{
    for (int i = 0; i < iovcnt; i++)
	if (iov[i].iov_len > 0)
	    return TRANS(WasmRead) (ciptr, iov[i].iov_base, (int) iov[i].iov_len);
    return 0;
}

static int
TRANS(WasmWritev) (XtransConnInfo ciptr, struct iovec *iov, int iovcnt)
{
    int total = 0;

    for (int i = 0; i < iovcnt; i++)
    {
	int n;

	if (iov[i].iov_len == 0)
	    continue;
	n = TRANS(WasmWrite) (ciptr, iov[i].iov_base, (int) iov[i].iov_len);
	if (n < 0)
	    return total > 0 ? total : -1;
	total += n;
    }
    return total;
}

static int
TRANS(WasmDisconnect) (XtransConnInfo ciptr)
{
    WasmConn *conn = (WasmConn *) ciptr->priv;

    if (conn == NULL)
	return 0;
    TRANS(WasmCloseFd) (&conn->write_fd);
    if (conn->remote_id > 0)
    {
	MAIN_THREAD_EM_ASM ({
	    Module.iceWasm.close ($0);
	}, conn->remote_id);
	conn->remote_id = 0;
    }
    return 0;
}

static int
TRANS(WasmClose) (XtransConnInfo ciptr)
{
    WasmConn *conn = (WasmConn *) ciptr->priv;

    if (conn != NULL && conn->listener != NULL)
    {
	WasmListener *listener = conn->listener;
	WasmListener **link;

	pthread_mutex_lock (&wasm_lock);
	for (link = &wasm_listeners; *link != NULL; link = &(*link)->next)
	    if (*link == listener)
	    {
		*link = listener->next;
		break;
	    }
	pthread_mutex_unlock (&wasm_lock);
	if (listener->remote)
	    MAIN_THREAD_EM_ASM ({
		Module.iceWasm.unlisten (UTF8ToString ($0));
	    }, listener->path);
	while (listener->pending != NULL)
	{
	    WasmPending *pending = listener->pending;

	    listener->pending = pending->next;
	    close (pending->read_fd);
	    close (pending->write_fd);
	    free (pending);
	}
	TRANS(WasmCloseFd) (&listener->notify_write);
	/* notify_read is ciptr->fd, closed below */
	free (listener);
	conn->listener = NULL;
    }
    TRANS(WasmDisconnect) (ciptr);
    if (ciptr->fd >= 0)
	close (ciptr->fd);
    ciptr->fd = -1;
    free (conn);
    ciptr->priv = NULL;
    return 0;
}

static Xtransport TRANS(WasmFuncs) = {
    .TransName = "wasm",
    .flags = TRANS_LOCAL,
#ifdef TRANS_CLIENT
    .OpenCOTSClient = TRANS(WasmOpenCOTSClient),
#endif
#ifdef TRANS_SERVER
    .nolisten = wasm_nolisten,
    .OpenCOTSServer = TRANS(WasmOpenCOTSServer),
#endif
#ifdef TRANS_REOPEN
    .ReopenCOTSServer = NULL,
#endif
    .SetOption = TRANS(WasmSetOption),
#ifdef TRANS_SERVER
    .CreateListener = TRANS(WasmCreateListener),
    .ResetListener = NULL,
    .Accept = TRANS(WasmAccept),
#endif
#ifdef TRANS_CLIENT
    .Connect = TRANS(WasmConnect),
#endif
    .BytesReadable = TRANS(WasmBytesReadable),
    .Read = TRANS(WasmRead),
    .Write = TRANS(WasmWrite),
    .Readv = TRANS(WasmReadv),
    .Writev = TRANS(WasmWritev),
#if XTRANS_SEND_FDS
    .SendFd = NULL,
    .RecvFd = NULL,
#endif
    .Disconnect = TRANS(WasmDisconnect),
    .Close = TRANS(WasmClose),
    .CloseForCloning = TRANS(WasmClose),
};
