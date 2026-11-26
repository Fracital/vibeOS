/* Exercise actual GDBus and GUnixFDList against the guest system bus.
 * No Linux host paths or devices are opened. */
#include <gio/gio.h>
#include <gio/gunixfdlist.h>
#include <fcntl.h>
#include <unistd.h>
#include <string.h>
#include <stdio.h>

static gboolean
wire_probe (GUnixFDList *list, int handle, gboolean little, GError **error)
{
	GDBusMessage *message = g_dbus_message_new_method_call (
		"org.freedesktop.UDisks2", "/org/freedesktop/UDisks2/Manager",
		"org.freedesktop.UDisks2.Manager", "LoopSetup");
	g_dbus_message_set_serial (message, 37);
	g_dbus_message_set_byte_order (message, little ?
		G_DBUS_MESSAGE_BYTE_ORDER_LITTLE_ENDIAN : G_DBUS_MESSAGE_BYTE_ORDER_BIG_ENDIAN);
	g_dbus_message_set_body (message, g_variant_new ("(h@a{sv})", handle,
		g_variant_new_array (G_VARIANT_TYPE ("{sv}"), NULL, 0)));
	g_dbus_message_set_unix_fd_list (message, list);
	gsize size = 0;
	guchar *blob = g_dbus_message_to_blob (message, &size,
		G_DBUS_CAPABILITY_FLAGS_UNIX_FD_PASSING, error);
	g_object_unref (message);
	if (!blob)
		return FALSE;
	GString *hex = g_string_sized_new (size * 2);
	for (gsize i = 0; i < size; i++)
		g_string_append_printf (hex, "%02x", blob[i]);
	g_print ("FD-WIRE-%s %s\n", little ? "LE" : "BE", hex->str);
	g_string_free (hex, TRUE);
	g_free (blob);
	return TRUE;
}

int
main (void)
{
	GError *error = NULL;
	GDBusConnection *bus;
	GUnixFDList *list;
	GVariantBuilder options;
	GVariant *reply;
	int fd, handle;
	const gchar *path;
	char bytes[8192];

	memset (bytes, 0x5a, sizeof bytes);
	fd = open ("/tmp/dbus-fd-probe.img", O_CREAT | O_EXCL | O_RDWR, 0600);
	if (fd < 0 || write (fd, bytes, sizeof bytes) != sizeof bytes)
		return 1;
	bus = g_bus_get_sync (G_BUS_TYPE_SYSTEM, NULL, &error);
	if (!bus)
		goto failed;
	if (!(g_dbus_connection_get_capabilities (bus) & G_DBUS_CAPABILITY_FLAGS_UNIX_FD_PASSING)) {
		g_printerr ("FD capability not negotiated\n");
		return 2;
	}
	list = g_unix_fd_list_new ();
	handle = g_unix_fd_list_append (list, fd, &error);
	close (fd);
	if (handle < 0)
		goto failed;
	if (!wire_probe (list, handle, TRUE, &error) ||
	    !wire_probe (list, handle, FALSE, &error))
		goto failed;
	g_variant_builder_init (&options, G_VARIANT_TYPE ("a{sv}"));
	reply = g_dbus_connection_call_with_unix_fd_list_sync (
		bus, "org.freedesktop.UDisks2", "/org/freedesktop/UDisks2/Manager",
		"org.freedesktop.UDisks2.Manager", "LoopSetup",
		g_variant_new ("(ha{sv})", handle, &options),
		G_VARIANT_TYPE ("(o)"), G_DBUS_CALL_FLAGS_NONE, 10000,
		list, NULL, NULL, &error);
	g_object_unref (list);
	if (!reply)
		goto failed;
	g_variant_get (reply, "(&o)", &path);
	g_print ("LOOP %s\n", path);
	/* The original fd and GUnixFDList are both closed now. The service
	 * must retain its own open description through Loop.Delete. */
	GVariant *deleted = g_dbus_connection_call_sync (
		bus, "org.freedesktop.UDisks2", path, "org.freedesktop.UDisks2.Loop",
		"Delete", g_variant_new ("(@a{sv})", g_variant_new_array (G_VARIANT_TYPE ("{sv}"), NULL, 0)), G_VARIANT_TYPE ("()"),
		G_DBUS_CALL_FLAGS_NONE, 10000, NULL, &error);
	g_variant_unref (reply);
	if (!deleted)
		goto failed;
	g_variant_unref (deleted);
	g_print ("DETACHED\n");
	g_object_unref (bus);
	return 0;

failed:
	g_printerr ("GDBus probe: %s\n", error ? error->message : "failed");
	g_clear_error (&error);
	return 3;
}
