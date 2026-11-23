/*
 * vibeOS session: D-Bus method calls with file descriptors on a connection
 * that cannot pass them (docs/VIBEOS_NATIVE_SESSION.md).
 *
 * The session bus of the vibeOS session runs over the wasm D-Bus transport
 * (wasm/xfce/dbus-wasm/gdbus-wasm-transport.c): a pair of kernel pipes, not
 * a Unix socket, so GDBus never negotiates G_DBUS_CAPABILITY_FLAGS_UNIX_FD_PASSING.
 * GApplication's remote command line (gapplicationimpl-dbus.c,
 * g_application_impl_command_line ()) still attaches the caller's stdin to
 * its org.gtk.Application.CommandLine call, and GDBus's writer then fails
 * with "Tried sending a file descriptor on unsupported stream" and closes
 * the whole connection. A second `thunar` or `mousepad` (from the menu or
 * the shell) therefore died with "The connection is closed" instead of
 * handing its command line to the running instance.
 *
 * Linked with -Wl,--wrap=g_dbus_connection_call_with_unix_fd_list and
 * -Wl,--wrap=g_dbus_connection_call_with_unix_fd_list_sync: when the
 * connection has no fd passing, the call is made without the fd list. The
 * receiving side of GApplication treats a missing fd list as "no stdin"
 * (g_application_command_line_get_stdin () returns NULL), which is what a
 * program sees without fd passing. Every other call is unchanged.
 *
 * Copyright (c) 2026 vibeOS contributors. LGPL-2.1-or-later, like GLib.
 */
#include <gio/gio.h>
#include <gio/gunixfdlist.h>

void __real_g_dbus_connection_call_with_unix_fd_list (GDBusConnection *connection,
                                                      const gchar *bus_name,
                                                      const gchar *object_path,
                                                      const gchar *interface_name,
                                                      const gchar *method_name,
                                                      GVariant *parameters,
                                                      const GVariantType *reply_type,
                                                      GDBusCallFlags flags,
                                                      gint timeout_msec,
                                                      GUnixFDList *fd_list,
                                                      GCancellable *cancellable,
                                                      GAsyncReadyCallback callback,
                                                      gpointer user_data);

GVariant *__real_g_dbus_connection_call_with_unix_fd_list_sync (GDBusConnection *connection,
                                                                const gchar *bus_name,
                                                                const gchar *object_path,
                                                                const gchar *interface_name,
                                                                const gchar *method_name,
                                                                GVariant *parameters,
                                                                const GVariantType *reply_type,
                                                                GDBusCallFlags flags,
                                                                gint timeout_msec,
                                                                GUnixFDList *fd_list,
                                                                GUnixFDList **out_fd_list,
                                                                GCancellable *cancellable,
                                                                GError **error);

static GUnixFDList *
passable (GDBusConnection *connection,
          GUnixFDList *fd_list)
{
  if (fd_list == NULL || g_unix_fd_list_get_length (fd_list) == 0)
    return fd_list;
  if (G_IS_DBUS_CONNECTION (connection)
      && (g_dbus_connection_get_capabilities (connection) & G_DBUS_CAPABILITY_FLAGS_UNIX_FD_PASSING) != 0)
    return fd_list;
  return NULL;
}

void
__wrap_g_dbus_connection_call_with_unix_fd_list (GDBusConnection *connection,
                                                 const gchar *bus_name,
                                                 const gchar *object_path,
                                                 const gchar *interface_name,
                                                 const gchar *method_name,
                                                 GVariant *parameters,
                                                 const GVariantType *reply_type,
                                                 GDBusCallFlags flags,
                                                 gint timeout_msec,
                                                 GUnixFDList *fd_list,
                                                 GCancellable *cancellable,
                                                 GAsyncReadyCallback callback,
                                                 gpointer user_data)
{
  __real_g_dbus_connection_call_with_unix_fd_list (connection, bus_name, object_path, interface_name, method_name,
                                                   parameters, reply_type, flags, timeout_msec,
                                                   passable (connection, fd_list), cancellable, callback, user_data);
}

GVariant *
__wrap_g_dbus_connection_call_with_unix_fd_list_sync (GDBusConnection *connection,
                                                      const gchar *bus_name,
                                                      const gchar *object_path,
                                                      const gchar *interface_name,
                                                      const gchar *method_name,
                                                      GVariant *parameters,
                                                      const GVariantType *reply_type,
                                                      GDBusCallFlags flags,
                                                      gint timeout_msec,
                                                      GUnixFDList *fd_list,
                                                      GUnixFDList **out_fd_list,
                                                      GCancellable *cancellable,
                                                      GError **error)
{
  return __real_g_dbus_connection_call_with_unix_fd_list_sync (connection, bus_name, object_path, interface_name,
                                                               method_name, parameters, reply_type, flags,
                                                               timeout_msec, passable (connection, fd_list),
                                                               out_fd_list, cancellable, error);
}
