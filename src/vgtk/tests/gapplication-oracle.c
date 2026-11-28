/* Differential oracle for src/vgtk/platform/gapplication.ts.
 *
 * A GApplication built against the host GLib, linked statically with the
 * session's gdbus-no-fd-passing.c through -Wl,--wrap like the wasm build:
 * the test bus listens on TCP, which cannot pass fds either, and without
 * the shim a remote GApplication aborts with "The connection is closed".
 * The JS test runs this program and the JS port as primary and
 * remote in every pairing on one dbus-daemon and compares what each side
 * prints, the exit statuses and the primary's event log.
 *
 * Environment: ORACLE_APP_ID, ORACLE_FLAGS (GApplicationFlags as a number),
 * ORACLE_LOG (file the primary appends its events to).
 * Options: --line=N, --status=N, --hold, --quit.
 *
 * SPDX-License-Identifier: LGPL-2.1-or-later
 */
#include <gio/gio.h>
#include <locale.h>
#include <stdio.h>
#include <stdlib.h>

static FILE *event_log;

static void
event (const gchar *format, ...)
{
  va_list args;

  va_start (args, format);
  vfprintf (event_log, format, args);
  va_end (args);
  fputc ('\n', event_log);
  fflush (event_log);
}

static void
quit_activated (GSimpleAction *action, GVariant *parameter, gpointer app)
{
  event ("action quit");
  g_application_quit (G_APPLICATION (app));
}

static void
open_file_activated (GSimpleAction *action, GVariant *parameter, gpointer app)
{
  event ("action open-file %s", g_variant_get_string (parameter, NULL));
}

static void
startup (GApplication *app)
{
  static const GActionEntry entries[] = {
    { "quit", quit_activated, NULL, NULL, NULL },
    { "open-file", open_file_activated, "s", NULL, NULL },
    { "wrap", NULL, NULL, "false", NULL },
  };

  event ("startup");
  g_action_map_add_action_entries (G_ACTION_MAP (app), entries, G_N_ELEMENTS (entries), app);
}

static void
activate (GApplication *app)
{
  event ("activate");
}

static void
open (GApplication *app, GFile **files, gint n_files, const gchar *hint)
{
  gint i;

  for (i = 0; i < n_files; i++)
    {
      gchar *uri = g_file_get_uri (files[i]);
      event ("open %s hint=%s", uri, hint);
      g_free (uri);
    }
}

static gint
command_line (GApplication *app, GApplicationCommandLine *cmdline)
{
  GVariantDict *options = g_application_command_line_get_options_dict (cmdline);
  gchar **argv = g_application_command_line_get_arguments (cmdline, NULL);
  gchar *joined = g_strjoinv ("|", argv);
  const gchar *cwd = g_application_command_line_get_cwd (cmdline);
  gint line = -1, status = 0;
  gint i;

  g_variant_dict_lookup (options, "line", "i", &line);
  g_variant_dict_lookup (options, "status", "i", &status);
  event ("command-line remote=%d cwd=%s line=%d argv=%s hold=%d",
         g_application_command_line_get_is_remote (cmdline), cwd ? cwd : "(null)", line, joined,
         g_variant_dict_contains (options, "hold"));
  for (i = 1; argv[i] != NULL; i++)
    {
      GFile *file = g_application_command_line_create_file_for_arg (cmdline, argv[i]);
      gchar *uri = g_file_get_uri (file);
      g_application_command_line_print (cmdline, "file %s\n", uri);
      g_free (uri);
      g_object_unref (file);
    }
  g_application_command_line_printerr (cmdline, "status %d\n", status);
  if (g_variant_dict_contains (options, "hold"))
    g_application_hold (app);
  g_free (joined);
  g_strfreev (argv);
  return status;
}

static gint
handle_local_options (GApplication *app, GVariantDict *options)
{
  GError *error = NULL;

  if (!g_variant_dict_contains (options, "quit"))
    return -1;
  if (!g_application_register (app, NULL, &error))
    {
      g_printerr ("%s\n", error->message);
      g_error_free (error);
      return 1;
    }
  if (!g_application_get_is_remote (app))
    {
      g_printerr ("Failed to find a running primary instance\n");
      return 1;
    }
  g_action_group_activate_action (G_ACTION_GROUP (app), "quit", NULL);
  return 0;
}

int
main (int argc, char **argv)
{
  GApplication *app;
  int status;

  /* as mousepad and Thunar main () do; g_printerr converts to the locale */
  setlocale (LC_ALL, "");
  event_log = fopen (g_getenv ("ORACLE_LOG"), "a");
  if (event_log == NULL)
    return 99;
  app = g_application_new (g_getenv ("ORACLE_APP_ID"), atoi (g_getenv ("ORACLE_FLAGS")));
  g_application_add_main_option (app, "line", 'l', G_OPTION_FLAG_NONE, G_OPTION_ARG_INT, "Line", "LINE");
  g_application_add_main_option (app, "status", '\0', G_OPTION_FLAG_NONE, G_OPTION_ARG_INT, "Status", "N");
  g_application_add_main_option (app, "hold", '\0', G_OPTION_FLAG_NONE, G_OPTION_ARG_NONE, "Hold", NULL);
  g_application_add_main_option (app, "quit", 'q', G_OPTION_FLAG_NONE, G_OPTION_ARG_NONE, "Quit", NULL);
  g_signal_connect (app, "startup", G_CALLBACK (startup), NULL);
  g_signal_connect (app, "activate", G_CALLBACK (activate), NULL);
  g_signal_connect (app, "open", G_CALLBACK (open), NULL);
  g_signal_connect (app, "command-line", G_CALLBACK (command_line), NULL);
  g_signal_connect (app, "handle-local-options", G_CALLBACK (handle_local_options), NULL);
  status = g_application_run (app, argc, argv);
  event ("exit %d", status);
  g_object_unref (app);
  return status;
}
