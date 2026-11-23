/* vibeOS XSMP smoke, session manager side.
 *
 * A small X Session Management Protocol manager on upstream libSM/libICE,
 * set up the way xfce4-session's ice-layer.c and sm-layer.c do it: ICE
 * listeners on every transport (here only "wasm"), MIT-MAGIC-COOKIE-1 data
 * for ICE and XSMP published with the upstream iceauth program, GLib I/O
 * watches on the listener and connection file descriptors, and the client
 * started as a child process with SESSION_MANAGER in its environment.
 *
 * Then it runs the shutdown sequence xfce4-session runs at logout: global
 * SaveYourself (shutdown, local save), wait for SaveYourselfDone, Die, wait
 * for the connection to close and the child to exit. Every step prints a
 * PASS or FAIL line that the browser smoke checks.
 *
 * usage: xsmp-manager [CLIENT-PROGRAM]   (default xsmp-client)
 */
#include <X11/ICE/ICElib.h>
#include <X11/ICE/ICEutil.h>
#include <X11/SM/SMlib.h>
#include <fcntl.h>
#include <glib.h>
#include <glib/gstdio.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

static GMainLoop *loop;
static SmsConn client_conn;
static gchar *client_id;
static int failures;
static int saw_properties;
static gboolean saved;
static gboolean closed;
static gboolean child_done;

#define PASS(...) (printf ("PASS " __VA_ARGS__), printf ("\n"), fflush (stdout))
#define FAIL(...) (failures++, printf ("FAIL " __VA_ARGS__), printf ("\n"), fflush (stdout))

static void
maybe_finish (void)
{
	if (closed && child_done)
		g_main_loop_quit (loop);
}

static gboolean
ice_process (GIOChannel *channel, GIOCondition condition, gpointer data)
{
	IceConn conn = data;

	if (IceProcessMessages (conn, NULL, NULL) == IceProcessMessagesIOError) {
		IceSetShutdownNegotiation (conn, False);
		IceCloseConnection (conn);
		return FALSE;
	}
	return TRUE;
}

static void
ice_watch (IceConn conn, IcePointer client_data, Bool opening, IcePointer *watch_data)
{
	if (opening) {
		GIOChannel *channel = g_io_channel_unix_new (IceConnectionNumber (conn));
		guint id = g_io_add_watch (channel, G_IO_IN | G_IO_ERR | G_IO_HUP, ice_process, conn);

		g_io_channel_unref (channel);
		*watch_data = GUINT_TO_POINTER (id);
		PASS ("ICE connection opened on fd %d", IceConnectionNumber (conn));
	} else {
		g_source_remove (GPOINTER_TO_UINT (*watch_data));
	}
}

static gboolean
ice_accept (GIOChannel *channel, GIOCondition condition, gpointer data)
{
	IceListenObj listener = data;
	IceAcceptStatus astatus;
	IceConnectStatus cstatus;
	IceConn conn;

	conn = IceAcceptConnection (listener, &astatus);
	if (astatus != IceAcceptSuccess) {
		FAIL ("IceAcceptConnection status %d", astatus);
		return TRUE;
	}
	do
		IceProcessMessages (conn, NULL, NULL);
	while ((cstatus = IceConnectionStatus (conn)) == IceConnectPending);
	if (cstatus != IceConnectAccepted) {
		FAIL ("ICE connection setup ended with status %d", cstatus);
		IceSetShutdownNegotiation (conn, False);
		IceCloseConnection (conn);
	} else {
		PASS ("ICE connection accepted and authenticated (MIT-MAGIC-COOKIE-1)");
	}
	return TRUE;
}

static Bool
host_auth (char *hostname)
{
	/* as xfce4-session's ice_auth_proc (): cookies only */
	return False;
}

static Status
sm_register (SmsConn conn, SmPointer data, char *previous_id)
{
	if (previous_id != NULL) {
		FAIL ("unexpected previous client id %s", previous_id);
		free (previous_id);
		return False;
	}
	client_id = SmsGenerateClientID (conn);
	if (client_id == NULL) {
		/* libSM without libuuid or TCP has no generator; this is
		 * xfsm_client_generate_id ()'s fallback, same format */
		gchar *id = g_strdup_printf ("10%.8x%.13ld%.10d%.4d", g_random_int (), (long) time (NULL), (int) getpid (), 0);
		client_id = strdup (id);
		g_free (id);
	}
	SmsRegisterClientReply (conn, client_id);
	PASS ("RegisterClient from the client process, assigned id %s", client_id);
	/* the client must have asked for its first SaveYourself; xfce4-session
	 * sends it for a new client, and so does this manager */
	SmsSaveYourself (conn, SmSaveLocal, False, SmInteractStyleNone, False);
	return True;
}

static void
sm_set_properties (SmsConn conn, SmPointer data, int n, SmProp **props)
{
	for (int i = 0; i < n; i++) {
		if (strcmp (props[i]->name, SmProgram) == 0 && props[i]->num_vals > 0)
			PASS ("SetProperties %s = %.*s", props[i]->name, props[i]->vals[0].length, (char *) props[i]->vals[0].value);
		if (strcmp (props[i]->name, SmRestartCommand) == 0)
			saw_properties |= 1;
		if (strcmp (props[i]->name, SmCloneCommand) == 0)
			saw_properties |= 2;
		SmFreeProperty (props[i]);
	}
	free (props);
	if (saw_properties == 3) {
		saw_properties = 7;
		PASS ("SetProperties carried the required SmRestartCommand and SmCloneCommand");
	}
}

static void
sm_save_yourself_done (SmsConn conn, SmPointer data, Bool success)
{
	if (!success) {
		FAIL ("SaveYourselfDone reported failure");
		return;
	}
	if (!saved) {
		saved = TRUE;
		PASS ("SaveYourselfDone for the initial save");
		/* logout: global save with shutdown, then Die */
		SmsSaveYourself (conn, SmSaveLocal, True, SmInteractStyleNone, False);
		PASS ("sent SaveYourself (shutdown) as xfce4-session does at logout");
		return;
	}
	PASS ("SaveYourselfDone for the shutdown save");
	SmsDie (conn);
	PASS ("sent Die");
}

static void
sm_close (SmsConn conn, SmPointer data, int n, char **reasons)
{
	IceConn ice = SmsGetIceConnection (conn);

	PASS ("CloseConnection from the client (%d reasons%s%s)", n, n > 0 ? ": " : "", n > 0 ? reasons[0] : "");
	SmFreeReasons (n, reasons);
	SmsCleanUp (conn);
	IceSetShutdownNegotiation (ice, False);
	IceCloseConnection (ice);
	closed = TRUE;
	maybe_finish ();
}

static void
sm_ignore_interact (SmsConn conn, SmPointer data, int dialog_type)
{
}

static void
sm_ignore_interact_done (SmsConn conn, SmPointer data, Bool cancel)
{
}

static void
sm_ignore_request (SmsConn conn, SmPointer data, int a, Bool b, int c, Bool d, Bool e)
{
}

static void
sm_ignore_p2 (SmsConn conn, SmPointer data)
{
}

static void
sm_ignore_delete (SmsConn conn, SmPointer data, int n, char **names)
{
	SmFreeReasons (n, names);
}

static void
sm_ignore_get (SmsConn conn, SmPointer data)
{
	SmsReturnProperties (conn, 0, NULL);
}

static Status
sm_new_client (SmsConn conn, SmPointer data, unsigned long *mask, SmsCallbacks *cb, char **reason)
{
	client_conn = conn;
	cb->register_client.callback = sm_register;
	cb->interact_request.callback = sm_ignore_interact;
	cb->interact_done.callback = sm_ignore_interact_done;
	cb->save_yourself_request.callback = sm_ignore_request;
	cb->save_yourself_phase2_request.callback = sm_ignore_p2;
	cb->save_yourself_done.callback = sm_save_yourself_done;
	cb->close_connection.callback = sm_close;
	cb->set_properties.callback = sm_set_properties;
	cb->delete_properties.callback = sm_ignore_delete;
	cb->get_properties.callback = sm_ignore_get;
	*mask = SmsRegisterClientProcMask | SmsInteractRequestProcMask | SmsInteractDoneProcMask
		| SmsSaveYourselfRequestProcMask | SmsSaveYourselfP2RequestProcMask
		| SmsSaveYourselfDoneProcMask | SmsCloseConnectionProcMask | SmsSetPropertiesProcMask
		| SmsDeletePropertiesProcMask | SmsGetPropertiesProcMask;
	PASS ("NewClient: XSMP protocol setup from %s", SmsClientHostName (conn));
	return True;
}

static void
child_watch (GPid pid, gint status, gpointer data)
{
	if (WIFEXITED (status) && WEXITSTATUS (status) == 0)
		PASS ("client process %d exited with status 0 (SIGCHLD, waitpid)", pid);
	else
		FAIL ("client process %d ended with wait status 0x%x", pid, status);
	g_spawn_close_pid (pid);
	child_done = TRUE;
	maybe_finish ();
}

static void
auth_entry (FILE *setup, const char *protocol, IceListenObj listener)
{
	IceAuthDataEntry entry;

	entry.protocol_name = (char *) protocol;
	entry.network_id = IceGetListenConnectionString (listener);
	entry.auth_name = "MIT-MAGIC-COOKIE-1";
	entry.auth_data = IceGenerateMagicCookie (16);
	entry.auth_data_length = 16;
	IceSetPaAuthData (1, &entry);
	fprintf (setup, "add %s \"\" %s MIT-MAGIC-COOKIE-1 ", protocol, entry.network_id);
	for (int i = 0; i < 16; i++)
		fprintf (setup, "%02x", (unsigned char) entry.auth_data[i]);
	fprintf (setup, "\n");
	free (entry.network_id);
	free (entry.auth_data);
}

static gboolean
timeout (gpointer data)
{
	FAIL ("timed out (saved %d, closed %d, child done %d)", saved, closed, child_done);
	g_main_loop_quit (loop);
	return FALSE;
}

int
main (int argc, char **argv)
{
	const char *client = argc > 1 ? argv[1] : "xsmp-client";
	IceListenObj *listeners;
	int n_listeners;
	char error[256];
	gchar *setup_name = NULL;
	gchar *ids, *out = NULL;
	gchar **envp;
	gchar *child_argv[] = { (gchar *) client, NULL };
	GError *err = NULL;
	FILE *setup;
	int status, fd;
	GPid pid;

	loop = g_main_loop_new (NULL, FALSE);
	if (!SmsInitialize ("vibeos-xsmp-smoke", "1.0", sm_new_client, NULL, host_auth, sizeof error, error)) {
		FAIL ("SmsInitialize: %s", error);
		return 1;
	}
	if (!IceListenForConnections (&n_listeners, &listeners, sizeof error, error)) {
		FAIL ("IceListenForConnections: %s", error);
		return 1;
	}
	ids = IceComposeNetworkIdList (n_listeners, listeners);
	PASS ("IceListenForConnections: %d listener(s), SESSION_MANAGER=%s", n_listeners, ids);
	IceAddConnectionWatch (ice_watch, NULL);

	fd = g_file_open_tmp (".xsmp-ICE-XXXXXX", &setup_name, &err);
	if (fd < 0) {
		FAIL ("temporary file: %s", err->message);
		return 1;
	}
	setup = fdopen (fd, "w");
	for (int i = 0; i < n_listeners; i++) {
		GIOChannel *channel = g_io_channel_unix_new (IceGetListenConnectionNumber (listeners[i]));

		g_io_add_watch (channel, G_IO_IN | G_IO_ERR | G_IO_HUP, ice_accept, listeners[i]);
		g_io_channel_unref (channel);
		auth_entry (setup, "ICE", listeners[i]);
		auth_entry (setup, "XSMP", listeners[i]);
		IceSetHostBasedAuthProc (listeners[i], host_auth);
	}
	fclose (setup);

	/* what ice_setup_listeners () does with system ("iceauth source FILE"),
	 * without a shell: run upstream iceauth as a child process */
	{
		gchar *iceauth_argv[] = { "iceauth", "source", setup_name, NULL };

		if (!g_spawn_sync (NULL, iceauth_argv, NULL, G_SPAWN_SEARCH_PATH, NULL, NULL, &out, NULL, &status, &err)) {
			FAIL ("iceauth: %s", err->message);
			return 1;
		}
		if (!g_spawn_check_wait_status (status, &err)) {
			FAIL ("iceauth source: %s", err->message);
			return 1;
		}
		PASS ("iceauth source wrote 2 MIT-MAGIC-COOKIE-1 entries (child exit status 0)");
		g_free (out);
		g_unlink (setup_name);
	}
	{
		gchar *list_argv[] = { "iceauth", "list", NULL };
		gint lines = 0;

		if (!g_spawn_sync (NULL, list_argv, NULL, G_SPAWN_SEARCH_PATH, NULL, NULL, &out, NULL, &status, &err)) {
			FAIL ("iceauth list: %s", err->message);
			return 1;
		}
		for (gchar *p = out; p && *p; p++)
			lines += *p == '\n';
		if (lines == 2 && strstr (out, "XSMP") && strstr (out, "wasm/"))
			PASS ("iceauth list (stdout captured through a pipe) shows the ICE and XSMP entries for %s", ids);
		else
			FAIL ("iceauth list printed %d lines: %s", lines, out ? out : "(null)");
		g_free (out);
	}

	envp = g_environ_setenv (g_get_environ (), "SESSION_MANAGER", ids, TRUE);
	if (!g_spawn_async (NULL, child_argv, envp, G_SPAWN_DO_NOT_REAP_CHILD | G_SPAWN_SEARCH_PATH,
	                    NULL, NULL, &pid, &err)) {
		FAIL ("starting %s: %s", client, err->message);
		return 1;
	}
	PASS ("started %s as pid %d", client, pid);
	g_child_watch_add (pid, child_watch, NULL);
	g_strfreev (envp);
	g_timeout_add_seconds (60, timeout, NULL);

	g_main_loop_run (loop);

	if (saw_properties != 7)
		FAIL ("client properties incomplete (%d)", saw_properties);
	if (failures == 0)
		PASS ("XSMP session lifecycle complete: register, save, shutdown save, die, exit");
	free (ids);
	return failures == 0 ? 0 : 1;
}
