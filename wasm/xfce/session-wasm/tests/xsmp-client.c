/* vibeOS XSMP smoke, client side.
 *
 * A plain libSM session client: SmcOpenConnection () with SESSION_MANAGER
 * from the environment and the cookie from ~/.ICEauthority, the required
 * properties, a GLib watch on the ICE connection, SaveYourselfDone on every
 * SaveYourself and a clean exit on Die. This is what XfceSMClient does for
 * XFCE applications, without GTK.
 */
#include <X11/ICE/ICElib.h>
#include <X11/SM/SMlib.h>
#include <glib.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static GMainLoop *loop;
static SmcConn conn;
static int saves;

static gboolean
ice_process (GIOChannel *channel, GIOCondition condition, gpointer data)
{
	if (IceProcessMessages (data, NULL, NULL) == IceProcessMessagesIOError) {
		printf ("client: ICE I/O error, the manager went away\n");
		g_main_loop_quit (loop);
		return FALSE;
	}
	return TRUE;
}

static void
save_yourself (SmcConn c, SmPointer data, int save_type, Bool shutdown, int interact, Bool fast)
{
	saves++;
	printf ("client: SaveYourself %d (type %d, shutdown %d, interact %d, fast %d)\n",
	        saves, save_type, shutdown, interact, fast);
	fflush (stdout);
	SmcSaveYourselfDone (c, True);
}

static void
die (SmcConn c, SmPointer data)
{
	printf ("client: Die after %d saves, closing the connection\n", saves);
	fflush (stdout);
	SmcCloseConnection (c, 0, NULL);
	conn = NULL;
	g_main_loop_quit (loop);
}

static void
save_complete (SmcConn c, SmPointer data)
{
}

static void
shutdown_cancelled (SmcConn c, SmPointer data)
{
}

static void
set_props (const char *program)
{
	SmPropValue program_value = { (int) strlen (program), (SmPointer) program };
	SmPropValue restart_values[] = { { (int) strlen (program), (SmPointer) program } };
	SmPropValue user_value = { 4, "xfce" };
	SmProp program_prop = { SmProgram, SmARRAY8, 1, &program_value };
	SmProp restart_prop = { SmRestartCommand, SmLISTofARRAY8, 1, restart_values };
	SmProp clone_prop = { SmCloneCommand, SmLISTofARRAY8, 1, restart_values };
	SmProp user_prop = { SmUserID, SmARRAY8, 1, &user_value };
	SmProp *props[] = { &program_prop, &restart_prop, &clone_prop, &user_prop };

	SmcSetProperties (conn, 4, props);
}

int
main (int argc, char **argv)
{
	SmcCallbacks callbacks = { 0 };
	char *client_id = NULL;
	char error[256] = "";
	GIOChannel *channel;

	loop = g_main_loop_new (NULL, FALSE);
	callbacks.save_yourself.callback = save_yourself;
	callbacks.die.callback = die;
	callbacks.save_complete.callback = save_complete;
	callbacks.shutdown_cancelled.callback = shutdown_cancelled;

	conn = SmcOpenConnection (NULL, NULL, SmProtoMajor, SmProtoMinor,
	                          SmcSaveYourselfProcMask | SmcDieProcMask
	                          | SmcSaveCompleteProcMask | SmcShutdownCancelledProcMask,
	                          &callbacks, NULL, &client_id, sizeof error, error);
	if (conn == NULL) {
		printf ("client: SmcOpenConnection failed: %s\n", error);
		return 2;
	}
	printf ("client: connected to %s, client id %s, vendor %s\n", g_getenv ("SESSION_MANAGER"),
	        client_id, SmcVendor (conn));
	fflush (stdout);
	set_props (argv[0]);

	channel = g_io_channel_unix_new (IceConnectionNumber (SmcGetIceConnection (conn)));
	g_io_add_watch (channel, G_IO_IN | G_IO_ERR | G_IO_HUP, ice_process, SmcGetIceConnection (conn));
	g_io_channel_unref (channel);

	g_main_loop_run (loop);
	free (client_id);
	return saves == 2 && conn == NULL ? 0 : 1;
}
