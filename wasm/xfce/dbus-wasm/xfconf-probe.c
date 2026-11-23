/* vibeOS libxfconf client probe.
 *
 * A plain libxfconf 4.21.2 program: it uses only the public Xfconf API
 * (xfconf_init, XfconfChannel) over the session bus named in
 * DBUS_SESSION_BUS_ADDRESS, and checks what upstream xfconfd stores and
 * signals. Each invocation is one process (one wasm module instance).
 *
 *   xfconf-probe set-typed CHANNEL
 *   xfconf-probe get-typed CHANNEL
 *   xfconf-probe watch CHANNEL COUNT TIMEOUT_MS
 *   xfconf-probe uint16-gvalue CHANNEL
 *   xfconf-probe names NAME            (bus: ListNames, GetNameOwner, a call to NAME)
 *   xfconf-probe watch-name NAME COUNT TIMEOUT_MS   (bus: NameOwnerChanged)
 *   xfconf-probe transform */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <gio/gio.h>
#include <xfconf/xfconf.h>

#define BASE "/probe"

static int failures;

static void
check (gboolean ok,
       const gchar *what,
       const gchar *detail)
{
	g_print ("%s %s%s%s\n", ok ? "ok" : "FAIL", what, detail ? ": " : "", detail ? detail : "");
	if (!ok)
		failures++;
}

static gchar *
describe (const GValue *value)
{
	gchar *contents;
	gchar *out;

	if (G_VALUE_TYPE (value) == G_TYPE_INVALID)
		return g_strdup ("(unset)");
	if (G_VALUE_TYPE (value) == XFCONF_TYPE_UINT16)
		return g_strdup_printf ("XfconfUint16 %u", xfconf_g_value_get_uint16 (value));
	if (G_VALUE_TYPE (value) == XFCONF_TYPE_INT16)
		return g_strdup_printf ("XfconfInt16 %d", xfconf_g_value_get_int16 (value));
	if (G_VALUE_TYPE (value) == G_TYPE_PTR_ARRAY) {
		GPtrArray *arr = g_value_get_boxed (value);
		GString *s = g_string_new ("GPtrArray [");
		guint i;

		for (i = 0; arr != NULL && i < arr->len; i++) {
			gchar *item = describe (g_ptr_array_index (arr, i));

			g_string_append_printf (s, "%s%s", i ? ", " : "", item);
			g_free (item);
		}
		g_string_append (s, "]");
		return g_string_free (s, FALSE);
	}
	contents = g_strdup_value_contents (value);
	out = g_strdup_printf ("%s %s", G_VALUE_TYPE_NAME (value), contents);
	g_free (contents);
	return out;
}

static int
set_typed (XfconfChannel *channel)
{
	const gchar *strv[] = { "alpha", "beta gamma", NULL };
	guint16 red = 65000, green = 32768, blue = 1, alpha = 65535;
	gint16 dx = -1234, dy = 32767;
	GPtrArray *arr;
	GValue *item;

	check (xfconf_channel_set_bool (channel, BASE "/bool", TRUE), "set bool", NULL);
	check (xfconf_channel_set_int (channel, BASE "/int", -42), "set int", NULL);
	check (xfconf_channel_set_uint (channel, BASE "/uint", 4000000000u), "set uint", NULL);
	check (xfconf_channel_set_uint64 (channel, BASE "/uint64", G_GUINT64_CONSTANT (18000000000000000000)), "set uint64", NULL);
	check (xfconf_channel_set_double (channel, BASE "/double", 3.25), "set double", NULL);
	check (xfconf_channel_set_string (channel, BASE "/string", "vibeOS \xe2\x98\x83 desktop"), "set string", NULL);
	check (xfconf_channel_set_string_list (channel, BASE "/strv", strv), "set string list", NULL);

	/* 16-bit values go through the array API, which stores them as
	 * uint/int on the wire (see xfconf_channel_set_array_valist ()). A
	 * single XfconfUint16 GValue does not survive: see uint16_gvalue (). */
	check (xfconf_channel_set_array (channel, BASE "/color",
	                                 XFCONF_TYPE_UINT16, &red, XFCONF_TYPE_UINT16, &green,
	                                 XFCONF_TYPE_UINT16, &blue, XFCONF_TYPE_UINT16, &alpha,
	                                 G_TYPE_INVALID), "set uint16 array", NULL);
	check (xfconf_channel_set_array (channel, BASE "/offset",
	                                 XFCONF_TYPE_INT16, &dx, XFCONF_TYPE_INT16, &dy,
	                                 G_TYPE_INVALID), "set int16 array", NULL);

	arr = g_ptr_array_new ();
	item = g_new0 (GValue, 1);
	g_value_init (item, G_TYPE_INT);
	g_value_set_int (item, 7);
	g_ptr_array_add (arr, item);
	item = g_new0 (GValue, 1);
	g_value_init (item, G_TYPE_STRING);
	g_value_set_string (item, "seven");
	g_ptr_array_add (arr, item);
	item = g_new0 (GValue, 1);
	g_value_init (item, G_TYPE_BOOLEAN);
	g_value_set_boolean (item, FALSE);
	g_ptr_array_add (arr, item);
	check (xfconf_channel_set_arrayv (channel, BASE "/array", arr), "set mixed array", NULL);
	xfconf_array_free (arr);
	return failures;
}

static void
expect (XfconfChannel *channel,
        const gchar *property,
        const gchar *wanted)
{
	GValue value = G_VALUE_INIT;
	gchar *got;

	if (!xfconf_channel_get_property (channel, property, &value)) {
		check (FALSE, property, "missing");
		return;
	}
	got = describe (&value);
	check (g_strcmp0 (got, wanted) == 0, property, got);
	g_free (got);
	g_value_unset (&value);
}

static int
get_typed (XfconfChannel *channel)
{
	gchar **strv;
	GHashTable *props;

	expect (channel, BASE "/bool", "gboolean TRUE");
	expect (channel, BASE "/int", "gint -42");
	expect (channel, BASE "/uint", "guint 4000000000");
	expect (channel, BASE "/uint64", "guint64 18000000000000000000");
	expect (channel, BASE "/double", "gdouble 3.250000");
	/* g_strdup_value_contents () escapes non-ASCII bytes */
	expect (channel, BASE "/string", "gchararray \"vibeOS \\342\\230\\203 desktop\"");
	expect (channel, BASE "/color", "GPtrArray [guint 65000, guint 32768, guint 1, guint 65535]");
	expect (channel, BASE "/offset", "GPtrArray [gint -1234, gint 32767]");
	{
		guint16 r = 0, g = 0, b = 0, a = 0;
		gint16 x = 0, y = 0;

		check (xfconf_channel_get_array (channel, BASE "/color", XFCONF_TYPE_UINT16, &r,
		                                 XFCONF_TYPE_UINT16, &g, XFCONF_TYPE_UINT16, &b,
		                                 XFCONF_TYPE_UINT16, &a, G_TYPE_INVALID)
		       && r == 65000 && g == 32768 && b == 1 && a == 65535,
		       BASE "/color", "get_array as guint16 65000,32768,1,65535");
		check (xfconf_channel_get_array (channel, BASE "/offset", XFCONF_TYPE_INT16, &x,
		                                 XFCONF_TYPE_INT16, &y, G_TYPE_INVALID)
		       && x == -1234 && y == 32767,
		       BASE "/offset", "get_array as gint16 -1234,32767");
	}
	expect (channel, BASE "/array", "GPtrArray [gint 7, gchararray \"seven\", gboolean FALSE]");

	strv = xfconf_channel_get_string_list (channel, BASE "/strv");
	check (strv != NULL && g_strv_length (strv) == 2
	       && g_strcmp0 (strv[0], "alpha") == 0 && g_strcmp0 (strv[1], "beta gamma") == 0,
	       BASE "/strv", "string list alpha|beta gamma");
	g_strfreev (strv);

	check (xfconf_channel_get_int (channel, BASE "/does-not-exist", 99) == 99, "default for missing property", NULL);
	props = xfconf_channel_get_properties (channel, BASE);
	check (props != NULL && g_hash_table_size (props) == 10, "get_properties count",
	       props ? (g_hash_table_size (props) == 10 ? "10" : "wrong") : "NULL");
	if (props)
		g_hash_table_destroy (props);
	return failures;
}

static GMainLoop *watch_loop;
static int watch_wanted;
static int watch_seen;
static GHashTable *watch_names;

static void
on_property_changed (XfconfChannel *channel,
                     const gchar *property,
                     const GValue *value,
                     gpointer user_data)
{
	gchar *text = describe (value);
	gchar *name = NULL;

	g_object_get (channel, "channel-name", &name, NULL);
	g_print ("SIGNAL %s %s %s\n", name, property, text);
	g_free (text);
	g_free (name);
	/* count distinct properties: a client that exits with calls in flight
	 * makes libxfconf repeat them, which can signal a property twice */
	g_hash_table_add (watch_names, g_strdup (property));
	watch_seen = g_hash_table_size (watch_names);
	if (watch_seen >= watch_wanted)
		g_main_loop_quit (watch_loop);
}

static gboolean
on_watch_timeout (gpointer data)
{
	g_print ("TIMEOUT after %d of %d signals\n", watch_seen, watch_wanted);
	g_main_loop_quit (watch_loop);
	return G_SOURCE_REMOVE;
}

static int
watch (XfconfChannel *channel,
       int count,
       int timeout_ms)
{
	GDBusConnection *bus;
	GVariant *reply;
	GError *error = NULL;

	watch_wanted = count;
	watch_names = g_hash_table_new_full (g_str_hash, g_str_equal, g_free, NULL);
	watch_loop = g_main_loop_new (NULL, FALSE);
	g_signal_connect (channel, "property-changed", G_CALLBACK (on_property_changed), NULL);

	/* the bus handles method calls in order, so once GetId returns every
	 * AddMatch this connection sent while subscribing is in effect */
	bus = g_bus_get_sync (G_BUS_TYPE_SESSION, NULL, &error);
	reply = bus ? g_dbus_connection_call_sync (bus, "org.freedesktop.DBus", "/org/freedesktop/DBus",
	                                          "org.freedesktop.DBus", "GetId", NULL,
	                                          G_VARIANT_TYPE ("(s)"), G_DBUS_CALL_FLAGS_NONE,
	                                          -1, NULL, &error)
	            : NULL;
	if (reply == NULL) {
		g_print ("FAIL GetId: %s\n", error->message);
		return 1;
	}
	g_variant_unref (reply);
	g_print ("READY %s\n", g_dbus_connection_get_unique_name (bus));
	g_object_unref (bus);

	g_timeout_add (timeout_ms, on_watch_timeout, NULL);
	g_main_loop_run (watch_loop);
	return watch_seen >= watch_wanted ? 0 : 1;
}

/* xfconf_channel_set_property () with an XfconfUint16 or XfconfInt16 GValue:
 * libxfconf's xfconf_gvalue_to_gvariant () maps them to D-Bus 'q'/'n' and
 * calls GLib g_dbus_gvalue_to_gvariant (), which reads the GValue with
 * g_value_get_uint ()/g_value_get_int (). Those reject the Xfconf types, so
 * libxfconf sends 0. The scenario reads the stored values back from another
 * process, because this process's XfconfCache still holds the local copy. */
static int
uint16_gvalue (XfconfChannel *channel)
{
	GValue v16 = G_VALUE_INIT;
	GValue s16 = G_VALUE_INIT;

	g_value_init (&v16, XFCONF_TYPE_UINT16);
	xfconf_g_value_set_uint16 (&v16, 65000);
	xfconf_channel_set_property (channel, "/gvalue16/uint16", &v16);
	g_value_unset (&v16);
	g_value_init (&s16, XFCONF_TYPE_INT16);
	xfconf_g_value_set_int16 (&s16, -1234);
	xfconf_channel_set_property (channel, "/gvalue16/int16", &s16);
	g_value_unset (&s16);

	g_print ("GVALUE16 set uint16=65000 int16=-1234 through xfconf_channel_set_property ()\n");
	return 0;
}

/* XfconfUint16/XfconfInt16 GValue transforms registered by
 * common/xfconf-types.c register_transforms () */
static int
transform (void)
{
	GValue u16 = G_VALUE_INIT;
	GValue str = G_VALUE_INIT;
	GValue from = G_VALUE_INIT;
	GValue back = G_VALUE_INIT;

	g_value_init (&u16, XFCONF_TYPE_UINT16);
	xfconf_g_value_set_uint16 (&u16, 4242);
	g_value_init (&str, G_TYPE_STRING);
	g_print ("TRANSFORM uint16->string transformable=%d ok=%d result=%s\n",
	         g_value_type_transformable (XFCONF_TYPE_UINT16, G_TYPE_STRING),
	         g_value_transform (&u16, &str),
	         g_value_get_string (&str) ? g_value_get_string (&str) : "(null)");

	g_value_init (&from, G_TYPE_STRING);
	g_value_set_string (&from, "4242");
	g_value_init (&back, XFCONF_TYPE_UINT16);
	xfconf_g_value_set_uint16 (&back, 1);
	g_print ("TRANSFORM string->uint16 transformable=%d ok=%d result=%u\n",
	         g_value_type_transformable (G_TYPE_STRING, XFCONF_TYPE_UINT16),
	         g_value_transform (&from, &back),
	         xfconf_g_value_get_uint16 (&back));
	return 0;
}

/* plain GDBus against the bus itself, no libxfconf */
static int
names (const gchar *name)
{
	GDBusConnection *bus;
	GVariant *reply;
	GError *error = NULL;
	const gchar **list = NULL;

	bus = g_bus_get_sync (G_BUS_TYPE_SESSION, NULL, &error);
	if (bus == NULL) {
		g_print ("FAIL bus: %s\n", error->message);
		return 1;
	}
	g_print ("UNIQUE %s\n", g_dbus_connection_get_unique_name (bus));
	reply = g_dbus_connection_call_sync (bus, "org.freedesktop.DBus", "/org/freedesktop/DBus",
	                                     "org.freedesktop.DBus", "ListNames", NULL,
	                                     G_VARIANT_TYPE ("(as)"), G_DBUS_CALL_FLAGS_NONE, -1, NULL, &error);
	if (reply != NULL) {
		gchar *joined;

		g_variant_get (reply, "(^a&s)", &list);
		joined = g_strjoinv (" ", (gchar **) list);
		g_print ("NAMES %s\n", joined);
		g_free (joined);
		g_free (list);
		g_variant_unref (reply);
	} else {
		g_print ("FAIL ListNames: %s\n", error->message);
		g_clear_error (&error);
	}
	reply = g_dbus_connection_call_sync (bus, "org.freedesktop.DBus", "/org/freedesktop/DBus",
	                                     "org.freedesktop.DBus", "GetNameOwner", g_variant_new ("(s)", name),
	                                     G_VARIANT_TYPE ("(s)"), G_DBUS_CALL_FLAGS_NONE, -1, NULL, &error);
	if (reply != NULL) {
		const gchar *owner;

		g_variant_get (reply, "(&s)", &owner);
		g_print ("OWNER %s %s\n", name, owner);
		g_variant_unref (reply);
	} else {
		gchar *remote = g_dbus_error_get_remote_error (error);

		g_print ("NOOWNER %s %s\n", name, remote ? remote : error->message);
		g_free (remote);
		g_clear_error (&error);
	}
	reply = g_dbus_connection_call_sync (bus, "org.freedesktop.DBus", "/org/freedesktop/DBus",
	                                     "org.freedesktop.DBus", "ListQueuedOwners", g_variant_new ("(s)", name),
	                                     G_VARIANT_TYPE ("(as)"), G_DBUS_CALL_FLAGS_NONE, -1, NULL, &error);
	if (reply != NULL) {
		gchar *joined;

		g_variant_get (reply, "(^a&s)", &list);
		joined = g_strjoinv (" ", (gchar **) list);
		g_print ("QUEUE %s [%s]\n", name, joined);
		g_free (joined);
		g_free (list);
		g_variant_unref (reply);
	} else {
		g_print ("FAIL ListQueuedOwners: %s\n", error->message);
		g_clear_error (&error);
	}
	/* a call to the name goes through the bus router, not the bus object */
	reply = g_dbus_connection_call_sync (bus, name, "/org/freedesktop/DBus/Peer/none",
	                                     "org.freedesktop.DBus.Peer", "Ping", NULL,
	                                     NULL, G_DBUS_CALL_FLAGS_NO_AUTO_START, -1, NULL, &error);
	if (reply != NULL) {
		g_print ("PING %s ok\n", name);
		g_variant_unref (reply);
	} else {
		gchar *remote = g_dbus_error_get_remote_error (error);

		g_print ("PING %s %s\n", name, remote ? remote : error->message);
		g_free (remote);
		g_clear_error (&error);
	}
	g_object_unref (bus);
	return 0;
}

static void
on_name_appeared (GDBusConnection *connection,
                  const gchar *name,
                  const gchar *owner,
                  gpointer user_data)
{
	g_print ("APPEARED %s %s\n", name, owner);
	if (++watch_seen >= watch_wanted)
		g_main_loop_quit (watch_loop);
}

static void
on_name_vanished (GDBusConnection *connection,
                  const gchar *name,
                  gpointer user_data)
{
	g_print ("VANISHED %s\n", name);
	if (++watch_seen >= watch_wanted)
		g_main_loop_quit (watch_loop);
}

static int
watch_name (const gchar *name,
            int count,
            int timeout_ms)
{
	guint id;

	watch_wanted = count;
	watch_loop = g_main_loop_new (NULL, FALSE);
	id = g_bus_watch_name (G_BUS_TYPE_SESSION, name, G_BUS_NAME_WATCHER_FLAGS_NONE,
	                       on_name_appeared, on_name_vanished, NULL, NULL);
	g_timeout_add (timeout_ms, on_watch_timeout, NULL);
	g_main_loop_run (watch_loop);
	g_bus_unwatch_name (id);
	return watch_seen >= watch_wanted ? 0 : 1;
}

int
main (int argc,
      char **argv)
{
	GError *error = NULL;
	XfconfChannel *channel = NULL;
	int rc;

	if (argc >= 2 && strcmp (argv[1], "transform") == 0) {
		/* the types are registered by xfconf_init (); no bus needed */
		g_type_ensure (XFCONF_TYPE_UINT16);
		return transform ();
	}
	if (argc == 3 && strcmp (argv[1], "names") == 0)
		return names (argv[2]);
	if (argc == 5 && strcmp (argv[1], "watch-name") == 0) {
		int rc = watch_name (argv[2], atoi (argv[3]), atoi (argv[4]));

		g_print ("%s xfconf-probe watch-name %s\n", rc == 0 ? "PASS" : "FAIL", argv[2]);
		return rc;
	}
	if (argc < 3) {
		g_printerr ("usage: xfconf-probe set-typed|get-typed|watch CHANNEL [COUNT TIMEOUT_MS]\n");
		return 2;
	}
	if (!xfconf_init (&error)) {
		g_print ("FAIL xfconf_init: %s\n", error->message);
		return 1;
	}
	channel = xfconf_channel_new (argv[2]);

	if (strcmp (argv[1], "set-typed") == 0)
		rc = set_typed (channel);
	else if (strcmp (argv[1], "get-typed") == 0)
		rc = get_typed (channel);
	else if (strcmp (argv[1], "uint16-gvalue") == 0)
		rc = uint16_gvalue (channel);
	else if (strcmp (argv[1], "watch") == 0 && argc == 5)
		rc = watch (channel, atoi (argv[3]), atoi (argv[4]));
	else {
		g_printerr ("unknown command %s\n", argv[1]);
		rc = 2;
	}

	g_object_unref (channel);
	xfconf_shutdown ();
	g_print ("%s xfconf-probe %s %s\n", rc == 0 ? "PASS" : "FAIL", argv[1], argv[2]);
	return rc == 0 ? 0 : 1;
}
