/*
 * vibeOS: a small GTK program that is a session client of upstream
 * xfce4-session through libxfce4ui's XfceSMClient, the way xfsettingsd,
 * xfwm4 or Thunar are on X11, but on the GTK Broadway display in a Web
 * Worker. Everything it uses is upstream API: GTK's and XfceSMClient's
 * option groups, xfce_sm_client_connect () (libSM SmcOpenConnection () over
 * the wasm ICE transport), the save-state, quit-requested, quit-cancelled
 * and quit signals, and xfce_sm_client_get_state_file ().
 *
 * --checkpoint asks xfce4-session for a checkpoint once the session is up,
 * with the org.xfce.Session.Manager.Checkpoint D-Bus method that
 * xfce4-session-settings' "Save Session" button calls. A checkpoint is a
 * SaveYourself (SmSaveBoth, no shutdown), which XfceSMClient turns into
 * save-state. A logout without saving the session is a SaveYourself
 * (SmSaveGlobal, shutdown, interact any), which XfceSMClient turns into
 * quit-requested only, then Die into quit.
 *
 * Every line on stdout starts with "smclient:" for the smoke.
 */
#include <stdarg.h>
#include <stdio.h>

#include <gtk/gtk.h>
#include <libxfce4ui/libxfce4ui.h>

static gboolean opt_checkpoint = FALSE;
static gint saves = 0;
static GtkWidget *status_label = NULL;
static guint checkpoint_tries = 0;

static const GOptionEntry entries[] = {
  { "checkpoint", 0, 0, G_OPTION_ARG_NONE, &opt_checkpoint, "Ask xfce4-session for a checkpoint once it is idle", NULL },
  { NULL },
};

static void
say (const gchar *format,
     ...)
{
  va_list args;
  gchar *text;

  va_start (args, format);
  text = g_strdup_vprintf (format, args);
  va_end (args);
  printf ("smclient: %s\n", text);
  fflush (stdout);
  if (status_label != NULL)
    gtk_label_set_text (GTK_LABEL (status_label), text);
  g_free (text);
}

static void
on_save_state (XfceSMClient *sm_client,
               gpointer user_data)
{
  const gchar *state_file = xfce_sm_client_get_state_file (sm_client);
  gchar *contents, *read_back = NULL;
  GError *error = NULL;
  gboolean written;

  saves++;
  contents = g_strdup_printf ("[xfce-smclient-test]\nsaves=%d\n", saves);
  written = state_file != NULL && g_file_set_contents (state_file, contents, -1, &error);
  if (written)
    g_file_get_contents (state_file, &read_back, NULL, NULL);
  say ("save-state %d state-file=%s written=%d verified=%d%s%s", saves,
       state_file != NULL ? state_file : "(none)", written,
       read_back != NULL && g_strcmp0 (read_back, contents) == 0,
       error != NULL ? " error=" : "", error != NULL ? error->message : "");
  g_clear_error (&error);
  g_free (read_back);
  g_free (contents);
}

static gboolean
on_quit_requested (XfceSMClient *sm_client,
                   gpointer user_data)
{
  /* a real application asks about unsaved work here and returns TRUE to
   * cancel the logout; this one has nothing unsaved */
  say ("quit-requested (logout asked, not cancelled)");
  return FALSE;
}

static void
on_quit_cancelled (XfceSMClient *sm_client,
                   gpointer user_data)
{
  say ("quit-cancelled");
}

static void
on_quit (XfceSMClient *sm_client,
         gpointer user_data)
{
  say ("quit after %d save-state signals, connected=%d", saves,
       xfce_sm_client_is_connected (sm_client));
  gtk_main_quit ();
}

static void
checkpoint_done (GObject *source,
                 GAsyncResult *result,
                 gpointer user_data);

static gboolean
request_checkpoint (gpointer user_data)
{
  GDBusConnection *bus = user_data;

  checkpoint_tries++;
  g_dbus_connection_call (bus, "org.xfce.SessionManager", "/org/xfce/SessionManager",
                          "org.xfce.Session.Manager", "Checkpoint", g_variant_new ("(s)", ""),
                          NULL, G_DBUS_CALL_FLAGS_NONE, -1, NULL, checkpoint_done, bus);
  return G_SOURCE_REMOVE;
}

static void
checkpoint_done (GObject *source,
                 GAsyncResult *result,
                 gpointer user_data)
{
  GError *error = NULL;
  GVariant *reply = g_dbus_connection_call_finish (G_DBUS_CONNECTION (source), result, &error);

  if (reply != NULL)
    {
      say ("Checkpoint accepted by org.xfce.SessionManager after %u request(s)", checkpoint_tries);
      g_variant_unref (reply);
      return;
    }
  /* xfce4-session answers BadState until its startup has finished */
  if (checkpoint_tries < 60)
    g_timeout_add (500, request_checkpoint, user_data);
  else
    say ("FAIL Checkpoint: %s", error->message);
  g_error_free (error);
}

int
main (int argc,
      char **argv)
{
  GOptionContext *context;
  GError *error = NULL;
  XfceSMClient *sm_client;
  GtkWidget *window, *box, *title;
  gchar **restart_command;
  gchar *restart;

  context = g_option_context_new (NULL);
  g_option_context_add_main_entries (context, entries, NULL);
  g_option_context_add_group (context, gtk_get_option_group (TRUE));
  g_option_context_add_group (context, xfce_sm_client_get_option_group (argc, argv));
  if (!g_option_context_parse (context, &argc, &argv, &error))
    {
      say ("FAIL options: %s", error->message);
      return 1;
    }
  g_option_context_free (context);

  window = gtk_window_new (GTK_WINDOW_TOPLEVEL);
  gtk_window_set_title (GTK_WINDOW (window), "XfceSMClient test");
  gtk_window_set_default_size (GTK_WINDOW (window), 360, 90);
  gtk_window_move (GTK_WINDOW (window), 480, 60);
  box = gtk_box_new (GTK_ORIENTATION_VERTICAL, 6);
  gtk_container_set_border_width (GTK_CONTAINER (box), 12);
  title = gtk_label_new ("XfceSMClient session client");
  status_label = gtk_label_new ("connecting");
  /* the status lines are long; keep the window at its default size */
  gtk_label_set_ellipsize (GTK_LABEL (status_label), PANGO_ELLIPSIZE_END);
  gtk_label_set_max_width_chars (GTK_LABEL (status_label), 48);
  gtk_box_pack_start (GTK_BOX (box), title, FALSE, FALSE, 0);
  gtk_box_pack_start (GTK_BOX (box), status_label, FALSE, FALSE, 0);
  gtk_container_add (GTK_CONTAINER (window), box);
  gtk_widget_show_all (window);

  sm_client = xfce_sm_client_get ();
  xfce_sm_client_set_restart_style (sm_client, XFCE_SM_CLIENT_RESTART_NORMAL);
  xfce_sm_client_set_priority (sm_client, XFCE_SM_CLIENT_PRIORITY_DEFAULT);
  g_signal_connect (sm_client, "save-state", G_CALLBACK (on_save_state), NULL);
  g_signal_connect (sm_client, "quit-requested", G_CALLBACK (on_quit_requested), NULL);
  g_signal_connect (sm_client, "quit-cancelled", G_CALLBACK (on_quit_cancelled), NULL);
  g_signal_connect (sm_client, "quit", G_CALLBACK (on_quit), NULL);

  if (!xfce_sm_client_connect (sm_client, &error))
    {
      say ("FAIL xfce_sm_client_connect: %s (SESSION_MANAGER=%s)", error->message,
           g_getenv ("SESSION_MANAGER") != NULL ? g_getenv ("SESSION_MANAGER") : "(unset)");
      return 1;
    }
  restart_command = xfce_sm_client_get_restart_command (sm_client);
  restart = restart_command != NULL ? g_strjoinv (" ", restart_command) : g_strdup ("(none)");
  say ("connected=%d client-id=%s resumed=%d SESSION_MANAGER=%s display=%s restart-command=[%s]",
       xfce_sm_client_is_connected (sm_client),
       xfce_sm_client_get_client_id (sm_client) != NULL ? xfce_sm_client_get_client_id (sm_client) : "(none)",
       xfce_sm_client_is_resumed (sm_client),
       g_getenv ("SESSION_MANAGER") != NULL ? g_getenv ("SESSION_MANAGER") : "(unset)",
       gdk_display_get_name (gdk_display_get_default ()), restart);
  g_free (restart);

  if (opt_checkpoint)
    {
      GDBusConnection *bus = g_bus_get_sync (G_BUS_TYPE_SESSION, NULL, &error);

      if (bus == NULL)
        {
          say ("FAIL session bus: %s", error->message);
          return 1;
        }
      g_timeout_add (500, request_checkpoint, bus);
    }

  gtk_main ();

  say ("main loop ended, exiting with status 0");
  g_object_unref (sm_client);
  return 0;
}
