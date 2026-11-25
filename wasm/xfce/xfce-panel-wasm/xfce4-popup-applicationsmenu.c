/*
 * Copyright (C) 2010 Nick Schermer <nick@xfce.org>
 * Copyright (C) 2026 vibeOS contributors (the script as a program)
 *
 * This library is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the Free
 * Software Foundation; either version 2 of the License, or (at your option)
 * any later version.
 *
 * This library is distributed in the hope that it will be useful, but WITHOUT
 * ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or
 * FITNESS FOR A PARTICULAR PURPOSE.  See the GNU General Public License for
 * more details.
 *
 * You should have received a copy of the GNU Lesser General Public
 * License along with this library; if not, write to the Free Software
 * Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA
 */

/*
 * xfce4-popup-applicationsmenu. Upstream xfce4-panel installs
 * plugins/applicationsmenu/xfce4-popup-applicationsmenu.sh, a /bin/sh
 * script, but a vibeOS session process can only start "#!vibeos-wasm NAME"
 * programs, and running "xfce4-panel --plugin-event" for each key press
 * would start a whole panel process (GTK and a display connection) to send
 * one D-Bus call. This is that script as a program: the same options and
 * output, the plugin event sent by the panel's own D-Bus client
 * (panel/panel-dbus-client.c, linked in), and the same fallback to
 * "xfdesktop --menu" when no panel has an Applications Menu plugin.
 * "xfce4-panel --plugin-event" shows an error dialog when the D-Bus call
 * fails; this program has no GTK and prints the error instead.
 */

/* the script's TEXTDOMAIN; upstream's other programs get it from config.h */
#define GETTEXT_PACKAGE "xfce4-panel"
#define DOMAIN GETTEXT_PACKAGE

#include "panel/panel-dbus-client.h"

#include <glib.h>
#include <glib/gi18n-lib.h>
#include <stdio.h>
#include <string.h>

static int
run (const gchar *const *argv)
{
  GError *error = NULL;
  gint status = 0;

  if (!g_spawn_sync (NULL, (gchar **) argv, NULL, G_SPAWN_SEARCH_PATH | G_SPAWN_CHILD_INHERITS_STDIN,
                     NULL, NULL, NULL, NULL, &status, &error))
    {
      g_printerr ("%s: %s\n", argv[0], error->message);
      g_error_free (error);
      return 127;
    }
  return g_spawn_check_wait_status (status, NULL) ? 0 : 1;
}

int
main (int argc,
      char **argv)
{
  const gchar *at_pointer = "false";
  gchar *name = g_path_get_basename (argv[0]);
  gchar *event;
  gboolean succeed, remote_succeed = FALSE;
  GError *error = NULL;

  bindtextdomain (DOMAIN, "/usr/share/locale");
  bind_textdomain_codeset (DOMAIN, "UTF-8");

  /* the script reads only its first argument */
  if (argc > 1)
    {
      if (strcmp (argv[1], "-h") == 0 || strcmp (argv[1], "--help") == 0)
        {
          g_print ("%s\n", g_dgettext (DOMAIN, "Usage:"));
          g_print ("  %s [%s...]\n\n", name, g_dgettext (DOMAIN, "OPTION"));
          g_print ("%s\n", g_dgettext (DOMAIN, "Options:"));
          g_print ("  -p, --pointer   %s\n", g_dgettext (DOMAIN, "Popup menu at current mouse position"));
          g_print ("  -h, --help      %s\n", g_dgettext (DOMAIN, "Show help options"));
          g_print ("  -V, --version   %s\n", g_dgettext (DOMAIN, "Print version information and exit"));
          return 0;
        }
      if (strcmp (argv[1], "-V") == 0 || strcmp (argv[1], "--version") == 0)
        {
          const gchar *version[] = { "xfce4-panel", "-V", name, NULL };
          return run (version);
        }
      if (strcmp (argv[1], "-p") == 0 || strcmp (argv[1], "--pointer") == 0)
        at_pointer = "true";
    }

  /* try to open panel menu, if this fails try xfdesktop */
  event = g_strconcat ("applicationsmenu:popup:bool:", at_pointer, NULL);
  succeed = panel_dbus_client_plugin_event (event, &remote_succeed, &error);
  g_free (event);
  if (succeed && remote_succeed)
    return 0;
  if (error != NULL)
    {
      g_printerr ("xfce4-panel: %s: %s\n", g_dgettext (DOMAIN, "Failed to send D-Bus message"), error->message);
      g_error_free (error);
    }

  {
    const gchar *menu[] = { "xfdesktop", "--menu", NULL };
    return run (menu);
  }
}
