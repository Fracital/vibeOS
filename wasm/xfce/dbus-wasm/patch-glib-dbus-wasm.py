#!/usr/bin/env python3
# Copy two GLib 2.86.0 GDBus sources from the pinned xfce-demo checkout and
# apply the vibeOS wasm32 changes. The port changes sit under __EMSCRIPTEN__,
# so on any other target the patched copies build the upstream code paths.
#
#   gio/gdbusaddress.c  the `wasm:bus=NAME` transport for D-Bus addresses
#   gio/gdbusdaemon.c   a bus with a `wasm:` address has no listening socket
#                       and accepts already-open byte streams instead; a lock
#                       serializes the router (GDBus worker thread) with the
#                       bus method handlers (bus thread)
#
# Two upstream GLib bugs are fixed unconditionally in gdbusdaemon.c (both are
# still present in GLib main on 2026-11-22): ListNames returned the hash
# table values (Client and Name structs) as strings, and ListQueuedOwners
# read NameOwner entries as Client structs and left out the primary owner.
#
# Usage: patch-glib-dbus-wasm.py [--check] GLIB_SOURCE [OUT_DIR]
# The upstream tree is only read. Each input must match its SHA-256 pin and
# each anchor must occur exactly once, otherwise nothing is written.
import hashlib
import os
import sys

PINS = {
	'gio/gdbusaddress.c': 'af8b1f5fce7ea523e0071d00b9762e7afffc48ec5315eb524717892899421d95',
	'gio/gdbusdaemon.c': '60a1595054c6c672dc25e3d88b1bd9d2a6c1194e9dc4b4ee97b0d47855dc4490',
}

# SHA-256 of the patched results, so a changed patch is noticed
OUTPUT_PINS = {
	'gio/gdbusaddress.c': '1fc31ced4c4aa5f9c914340e983902b475c167084a107f3ea93e9fb2d67073d2',
	'gio/gdbusdaemon.c': 'c94916c2545b7df92bfe3ec75e772ff36d85345449eb0d56a2264d24746046f0',
}

ADDRESS = [
	(
		'#include "glibintl.h"\n',
		'#include "glibintl.h"\n'
		'\n'
		'#ifdef __EMSCRIPTEN__\n'
		'/* vibeOS wasm32: a page has no sockets for D-Bus, so the `wasm:` transport\n'
		' * opens a byte stream to a GDBusDaemon in this or another wasm module.\n'
		' * Implemented in vibeOS wasm/xfce/dbus-wasm/gdbus-wasm-transport.c. */\n'
		'GIOStream *_g_dbus_wasm_transport_connect (const gchar   *bus,\n'
		'                                           GCancellable  *cancellable,\n'
		'                                           GError       **error);\n'
		'#endif\n',
	),
	(
		'static gboolean\n'
		'is_valid_nonce_tcp (const gchar  *address_entry,\n',
		'#ifdef __EMSCRIPTEN__\n'
		'static gboolean\n'
		'is_valid_wasm (const gchar  *address_entry,\n'
		'               GHashTable   *key_value_pairs,\n'
		'               GError      **error)\n'
		'{\n'
		'  GHashTableIter iter;\n'
		'  const gchar *key;\n'
		'\n'
		'  g_hash_table_iter_init (&iter, key_value_pairs);\n'
		'  while (g_hash_table_iter_next (&iter, (gpointer *) &key, NULL))\n'
		'    {\n'
		'      if (g_strcmp0 (key, "bus") != 0 && g_strcmp0 (key, "guid") != 0)\n'
		'        {\n'
		'          g_set_error (error, G_IO_ERROR, G_IO_ERROR_INVALID_ARGUMENT,\n'
		'                       _("Unsupported key “%s” in address entry “%s”"),\n'
		'                       key, address_entry);\n'
		'          return FALSE;\n'
		'        }\n'
		'    }\n'
		'  if (g_hash_table_lookup (key_value_pairs, "bus") == NULL)\n'
		'    {\n'
		'      g_set_error (error, G_IO_ERROR, G_IO_ERROR_INVALID_ARGUMENT,\n'
		'                   _("Error in address “%s”: the %s attribute is missing or malformed"),\n'
		'                   address_entry, "bus");\n'
		'      return FALSE;\n'
		'    }\n'
		'  return TRUE;\n'
		'}\n'
		'#endif\n'
		'\n'
		'static gboolean\n'
		'is_valid_nonce_tcp (const gchar  *address_entry,\n',
	),
	(
		'        supported = is_valid_nonce_tcp (a[n], key_value_pairs, error);\n'
		'      else if (g_strcmp0 (a[n], "autolaunch:") == 0)\n',
		'        supported = is_valid_nonce_tcp (a[n], key_value_pairs, error);\n'
		'#ifdef __EMSCRIPTEN__\n'
		'      else if (g_strcmp0 (transport_name, "wasm") == 0)\n'
		'        supported = is_valid_wasm (a[n], key_value_pairs, error);\n'
		'#endif\n'
		'      else if (g_strcmp0 (a[n], "autolaunch:") == 0)\n',
	),
	(
		'      /* TODO: deal with family key/value-pair */\n'
		'      connectable = g_network_address_new (host, port);\n'
		'    }\n',
		'      /* TODO: deal with family key/value-pair */\n'
		'      connectable = g_network_address_new (host, port);\n'
		'    }\n'
		'#ifdef __EMSCRIPTEN__\n'
		'  else if (g_strcmp0 (transport_name, "wasm") == 0)\n'
		'    {\n'
		'      if (is_valid_wasm (address_entry, key_value_pairs, error))\n'
		'        ret = _g_dbus_wasm_transport_connect (g_hash_table_lookup (key_value_pairs, "bus"),\n'
		'                                              cancellable, error);\n'
		'      goto out;\n'
		'    }\n'
		'#endif\n',
	),
]

DAEMON = [
	(
		'static guint g_dbus_daemon_signals[NR_SIGNALS];\n',
		'static guint g_dbus_daemon_signals[NR_SIGNALS];\n'
		'\n'
		'#ifdef __EMSCRIPTEN__\n'
		'/* vibeOS wasm32: route_message () runs in the GDBus worker thread from\n'
		' * filter_function (), while client_new (), client_free () and the\n'
		' * org.freedesktop.DBus handlers run in the bus thread, and both sides read\n'
		' * and change daemon->clients, daemon->names and the match lists. The bus\n'
		' * thread holds this lock except while it polls (gdbus-wasm-bus.c). */\n'
		'static GRecMutex wasm_daemon_lock;\n'
		'\n'
		'GRecMutex *\n'
		'_g_dbus_daemon_wasm_get_lock (void)\n'
		'{\n'
		'  return &wasm_daemon_lock;\n'
		'}\n'
		'#endif\n',
	),
	(
		'      g_dbus_message_set_sender (message, client->id);\n'
		'\n'
		'      return route_message (client, message);\n',
		'#ifdef __EMSCRIPTEN__\n'
		'      g_rec_mutex_lock (&wasm_daemon_lock);\n'
		'      g_dbus_message_set_sender (message, client->id);\n'
		'      message = route_message (client, message);\n'
		'      g_rec_mutex_unlock (&wasm_daemon_lock);\n'
		'      return message;\n'
		'#else\n'
		'      g_dbus_message_set_sender (message, client->id);\n'
		'\n'
		'      return route_message (client, message);\n'
		'#endif\n',
	),
	(
		'  clients = g_hash_table_get_values_as_ptr_array (daemon->clients);\n'
		'  array = g_steal_pointer (&clients);\n'
		'\n'
		'  names = g_hash_table_get_values_as_ptr_array (daemon->names);\n',
		'  /* upstream fix: the keys are the names, the values are structs */\n'
		'  clients = g_hash_table_get_keys_as_ptr_array (daemon->clients);\n'
		'  array = g_steal_pointer (&clients);\n'
		'\n'
		'  names = g_hash_table_get_keys_as_ptr_array (daemon->names);\n',
	),
	(
		'  if (name && name->owner)\n'
		'    {\n'
		'      for (l = name->queue; l != NULL; l = l->next)\n'
		'\t{\n'
		'\t  Client *client = l->data;\n'
		'\n'
		'\t  g_ptr_array_add (array, client->id);\n'
		'\t}\n'
		'    }\n',
		'  /* upstream fix: the primary owner comes first, and the queue holds\n'
		'   * NameOwner entries, not Client structs */\n'
		'  if (name && name->owner)\n'
		'    {\n'
		'      g_ptr_array_add (array, name->owner->client->id);\n'
		'      for (l = name->queue; l != NULL; l = l->next)\n'
		'\t{\n'
		'\t  NameOwner *owner = l->data;\n'
		'\n'
		'\t  g_ptr_array_add (array, owner->client->id);\n'
		'\t}\n'
		'    }\n',
	),
	(
		'  daemon->server = g_dbus_server_new_sync (daemon->address,\n',
		'#ifdef __EMSCRIPTEN__\n'
		'  /* vibeOS wasm32: a `wasm:` bus has no listening socket. Connections\n'
		'   * arrive as byte streams through _g_dbus_daemon_wasm_add_stream (). */\n'
		'  if (g_str_has_prefix (daemon->address, "wasm:"))\n'
		'    return TRUE;\n'
		'#endif\n'
		'\n'
		'  daemon->server = g_dbus_server_new_sync (daemon->address,\n',
	),
	(
		'  g_hash_table_destroy (daemon->names);\n'
		'\n'
		'  g_object_unref (daemon->server);\n',
		'  g_hash_table_destroy (daemon->names);\n'
		'\n'
		'#ifdef __EMSCRIPTEN__\n'
		'  g_clear_object (&daemon->server);\n'
		'#else\n'
		'  g_object_unref (daemon->server);\n'
		'#endif\n',
	),
	(
		'const char *\n'
		'_g_dbus_daemon_get_address (GDBusDaemon *daemon)\n'
		'{\n'
		'  return g_dbus_server_get_client_address (daemon->server);\n'
		'}\n',
		'const char *\n'
		'_g_dbus_daemon_get_address (GDBusDaemon *daemon)\n'
		'{\n'
		'#ifdef __EMSCRIPTEN__\n'
		'  if (daemon->server == NULL)\n'
		'    return daemon->address;\n'
		'#endif\n'
		'  return g_dbus_server_get_client_address (daemon->server);\n'
		'}\n'
		'\n'
		'#ifdef __EMSCRIPTEN__\n'
		'/* vibeOS wasm32: the counterpart of GDBusServer on_run () for a stream\n'
		' * that is already connected. The peer authenticates with the real GDBus\n'
		' * SASL server; pipes carry no peer credentials, so EXTERNAL cannot\n'
		' * succeed and ANONYMOUS is what a client negotiates. Must be called from\n'
		' * the thread that owns the daemon\'s main context. */\n'
		'static gboolean\n'
		'wasm_allow_mechanism (GDBusAuthObserver *observer,\n'
		'                      const gchar       *mechanism,\n'
		'                      gpointer           user_data)\n'
		'{\n'
		'  return g_strcmp0 (mechanism, "EXTERNAL") == 0 ||\n'
		'         g_strcmp0 (mechanism, "ANONYMOUS") == 0;\n'
		'}\n'
		'\n'
		'static void\n'
		'wasm_connection_ready (GObject      *source_object,\n'
		'                       GAsyncResult *res,\n'
		'                       gpointer      user_data)\n'
		'{\n'
		'  GDBusDaemon *daemon = user_data;\n'
		'  GDBusConnection *connection;\n'
		'  GError *error = NULL;\n'
		'\n'
		'  connection = g_dbus_connection_new_finish (res, &error);\n'
		'  if (connection == NULL)\n'
		'    {\n'
		'      g_warning ("wasm bus: connection rejected: %s", error->message);\n'
		'      g_error_free (error);\n'
		'    }\n'
		'  else\n'
		'    {\n'
		'      if (on_new_connection (NULL, connection, daemon))\n'
		'        g_dbus_connection_start_message_processing (connection);\n'
		'      g_object_unref (connection);\n'
		'    }\n'
		'  g_object_unref (daemon);\n'
		'}\n'
		'\n'
		'void\n'
		'_g_dbus_daemon_wasm_add_stream (GDBusDaemon *daemon,\n'
		'                                GIOStream   *stream)\n'
		'{\n'
		'  GDBusAuthObserver *observer;\n'
		'\n'
		'  observer = g_dbus_auth_observer_new ();\n'
		'  g_signal_connect (observer, "allow-mechanism",\n'
		'                    G_CALLBACK (wasm_allow_mechanism), NULL);\n'
		'  g_dbus_connection_new (stream, daemon->guid,\n'
		'                         G_DBUS_CONNECTION_FLAGS_AUTHENTICATION_SERVER |\n'
		'                         G_DBUS_CONNECTION_FLAGS_AUTHENTICATION_ALLOW_ANONYMOUS |\n'
		'                         G_DBUS_CONNECTION_FLAGS_DELAY_MESSAGE_PROCESSING,\n'
		'                         observer, NULL, wasm_connection_ready,\n'
		'                         g_object_ref (daemon));\n'
		'  g_object_unref (observer);\n'
		'}\n'
		'#endif\n',
	),
]


def patch(text, edits, name):
	for old, new in edits:
		count = text.count(old)
		if count != 1:
			raise SystemExit(f'{name}: anchor occurs {count} times: {old.splitlines()[0]!r}')
		text = text.replace(old, new)
	return text


def main(argv):
	check = len(argv) > 1 and argv[1] == '--check'
	args = argv[2:] if check else argv[1:]
	if len(args) != (1 if check else 2):
		raise SystemExit('Usage: patch-glib-dbus-wasm.py [--check] GLIB_SOURCE [OUT_DIR]')
	source = args[0]
	texts = {}
	for rel, pin in PINS.items():
		with open(os.path.join(source, rel), 'rb') as f:
			data = f.read()
		digest = hashlib.sha256(data).hexdigest()
		if digest != pin:
			raise SystemExit(f'{rel}: SHA-256 {digest} does not match pin {pin}')
		texts[rel] = data.decode('utf-8')
	address = patch(texts['gio/gdbusaddress.c'], ADDRESS, 'gdbusaddress.c')
	daemon = patch(texts['gio/gdbusdaemon.c'], DAEMON, 'gdbusdaemon.c')
	for rel, text in (('gio/gdbusaddress.c', address), ('gio/gdbusdaemon.c', daemon)):
		digest = hashlib.sha256(text.encode()).hexdigest()
		if digest != OUTPUT_PINS[rel]:
			raise SystemExit(f'patched {rel}: SHA-256 {digest} does not match pin {OUTPUT_PINS[rel]}')
	if check:
		print('PASS GLib gdbusaddress.c and gdbusdaemon.c match their pins and patch to the pinned results')
		return
	out = args[1]
	os.makedirs(out, exist_ok=True)
	for rel, text in (('gio/gdbusaddress.c', address), ('gio/gdbusdaemon.c', daemon)):
		path = os.path.join(out, os.path.basename(rel))
		with open(path, 'w', encoding='utf-8') as f:
			f.write(text)
		print(f'patched {rel} -> {path} sha256={hashlib.sha256(text.encode()).hexdigest()}')


main(sys.argv)
