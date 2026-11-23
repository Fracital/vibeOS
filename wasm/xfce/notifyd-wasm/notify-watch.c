/*
 * notify-watch: a small GDBus client for the vibeOS xfce4-notifyd page.
 *
 * It is a separate process on the session bus that observes the
 * notification server the way any client does: it watches the name
 * org.freedesktop.Notifications, and each time the name gets an owner asks
 * it for GetServerInformation and GetCapabilities; it prints every
 * NotificationClosed and ActionInvoked signal the server emits. One line
 * each:
 *
 *   owner UNIQUE-NAME     (and "no owner" when the name is released)
 *   server NAME VENDOR VERSION SPEC
 *   capabilities CAP,CAP,...
 *   closed ID REASON      (1 expired, 2 dismissed, 3 CloseNotification, 4 other)
 *   action ID KEY
 *
 * This is vibeOS test code, not part of xfce4-notifyd. It uses only GIO.
 */
#include <stdio.h>
#include <gio/gio.h>

#define NAME "org.freedesktop.Notifications"
#define PATH "/org/freedesktop/Notifications"

static void
on_signal (GDBusConnection *connection, const gchar *sender, const gchar *path,
           const gchar *iface, const gchar *signal, GVariant *params, gpointer data)
{
  guint32 id, reason;
  const gchar *key;

  if (g_strcmp0 (signal, "NotificationClosed") == 0)
    {
      g_variant_get (params, "(uu)", &id, &reason);
      printf ("notify-watch: closed %u %u\n", id, reason);
    }
  else if (g_strcmp0 (signal, "ActionInvoked") == 0)
    {
      g_variant_get (params, "(u&s)", &id, &key);
      printf ("notify-watch: action %u %s\n", id, key);
    }
  fflush (stdout);
}

static void
on_appeared (GDBusConnection *bus, const gchar *name, const gchar *owner, gpointer data)
{
  GError *error = NULL;
  GVariant *reply;

  printf ("notify-watch: owner %s\n", owner);
  reply = g_dbus_connection_call_sync (bus, NAME, PATH, NAME, "GetServerInformation", NULL,
                                       G_VARIANT_TYPE ("(ssss)"), G_DBUS_CALL_FLAGS_NONE,
                                       10000, NULL, &error);
  if (reply == NULL)
    {
      printf ("notify-watch: GetServerInformation failed: %s\n", error->message);
      g_clear_error (&error);
    }
  else
    {
      const gchar *server, *vendor, *version, *spec;

      g_variant_get (reply, "(&s&s&s&s)", &server, &vendor, &version, &spec);
      printf ("notify-watch: server %s %s %s %s\n", server, vendor, version, spec);
      g_variant_unref (reply);
    }

  reply = g_dbus_connection_call_sync (bus, NAME, PATH, NAME, "GetCapabilities", NULL,
                                       G_VARIANT_TYPE ("(as)"), G_DBUS_CALL_FLAGS_NONE,
                                       10000, NULL, &error);
  if (reply == NULL)
    {
      printf ("notify-watch: GetCapabilities failed: %s\n", error->message);
      g_clear_error (&error);
    }
  else
    {
      GVariantIter *iter;
      const gchar *cap;
      GString *caps = g_string_new (NULL);

      g_variant_get (reply, "(as)", &iter);
      while (g_variant_iter_next (iter, "&s", &cap))
        g_string_append_printf (caps, "%s%s", caps->len ? "," : "", cap);
      printf ("notify-watch: capabilities %s\n", caps->str);
      g_string_free (caps, TRUE);
      g_variant_iter_free (iter);
      g_variant_unref (reply);
    }
  fflush (stdout);
}

static void
on_vanished (GDBusConnection *bus, const gchar *name, gpointer data)
{
  printf ("notify-watch: no owner\n");
  fflush (stdout);
}

int
main (int argc, char **argv)
{
  GError *error = NULL;
  GDBusConnection *bus;
  GMainLoop *loop;

  bus = g_bus_get_sync (G_BUS_TYPE_SESSION, NULL, &error);
  if (bus == NULL)
    {
      fprintf (stderr, "notify-watch: no session bus: %s\n", error->message);
      return 1;
    }
  g_dbus_connection_signal_subscribe (bus, NULL, NAME, NULL, PATH, NULL,
                                      G_DBUS_SIGNAL_FLAGS_NONE, on_signal, NULL, NULL);
  g_bus_watch_name_on_connection (bus, NAME, G_BUS_NAME_WATCHER_FLAGS_NONE,
                                  on_appeared, on_vanished, NULL, NULL);

  loop = g_main_loop_new (NULL, FALSE);
  g_main_loop_run (loop);
  return 0;
}
