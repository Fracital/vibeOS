/*
 * vibeOS session: xfconfd says when it owns its bus name
 * (docs/VIBEOS_SESSION.md, "Startup").
 *
 * The session page must not start a program that reads Xfconf before
 * xfconfd owns org.xfce.Xfconf on the session bus. It used to find that out
 * by running xfconf-query every 100 ms until one answered, and each try was
 * a new process with a module of its own. Upstream xfconfd (xfconfd/main.c)
 * calls g_bus_own_name () once, after the daemon object and its backend are
 * set up, with no name-acquired callback.
 *
 * Linked into xfconfd only, with -Wl,--wrap=g_bus_own_name: the call is
 * unchanged except that a name-acquired callback writes one line,
 * "vibeos-xfconfd: owns NAME", to stdout and then calls the program's own
 * callback, if it had one. The page waits for that line
 * (vibeos-session.mjs, waitForXfconfd ()).
 *
 * Copyright (c) 2026 vibeOS contributors. LGPL-2.1-or-later, like GLib.
 */
#include <gio/gio.h>
#include <stdio.h>

guint __real_g_bus_own_name (GBusType bus_type, const gchar *name, GBusNameOwnerFlags flags,
                             GBusAcquiredCallback bus_acquired_handler,
                             GBusNameAcquiredCallback name_acquired_handler,
                             GBusNameLostCallback name_lost_handler,
                             gpointer user_data, GDestroyNotify user_data_free_func);

/* xfconfd owns one name; a second call keeps its own callback here too */
static GBusNameAcquiredCallback program_acquired;

static void
name_acquired (GDBusConnection *connection, const gchar *name, gpointer user_data)
{
  printf ("vibeos-xfconfd: owns %s\n", name);
  fflush (stdout);
  if (program_acquired != NULL)
    program_acquired (connection, name, user_data);
}

guint
__wrap_g_bus_own_name (GBusType bus_type, const gchar *name, GBusNameOwnerFlags flags,
                       GBusAcquiredCallback bus_acquired_handler,
                       GBusNameAcquiredCallback name_acquired_handler,
                       GBusNameLostCallback name_lost_handler,
                       gpointer user_data, GDestroyNotify user_data_free_func)
{
  program_acquired = name_acquired_handler;
  return __real_g_bus_own_name (bus_type, name, flags, bus_acquired_handler, name_acquired,
                                name_lost_handler, user_data, user_data_free_func);
}
