#!/usr/bin/env python3
"""Copy upstream GTK 3.24.53 Broadway sources and apply the vibeOS
wasm32 transport and local drag patches.

Every change is guarded by __EMSCRIPTEN__, so the patched files still build
the original socket and POSIX shared memory code on other targets. The
originals in xfce-demo/upstream are never modified; their SHA-256 must match
the pins below or nothing is written.

Usage: patch-broadway-wasm.py <gtk3-source-root> <output-dir>
"""
import hashlib
import pathlib
import sys

PINS = {
    'gdk/broadway/broadway-output.c': 'c939cf97e01e0180734abc86b4104f564e5c5dc864935036a3031dc4c1defdfb',
    'gdk/broadway/gdkbroadway-server.c': 'dedccd213fdc4d570d7eb9466ff6c0c07825a835d4ae38c89520774aebe8e13c',
    'gdk/broadway/broadwayd.c': '64f6d777ea9e03b4d4fb70d9c8ca05a481bcb7a596f7fd14740d6e0cb849be1c',
    'gdk/broadway/broadway-server.c': 'fe9801055b16d80ab06e7351761bf55e8cd33951ac874ede79c562a3e2c6da76',
    'gdk/broadway/gdkdnd-broadway.c': '03728c9f14c10208e8a0fc710f1cdff4a8d9c45b674b82e614a014824b757b9e',
    'gtk/gtkdnd.c': '5adba35b3cc8c4dc6c5afe1d6605ee9113f8908223d79cf8a6e98fee17d2eb01',
}

CLIENT = [
    # host declarations
    ('#include "gdkintl.h"\n',
     '#include "gdkintl.h"\n\n'
     '#ifdef __EMSCRIPTEN__\n'
     '#include "broadway-wasm-host.h"\n'
     '#endif\n'),
    # :wasm display selects the in-process stream instead of a socket
    ('  if (display == NULL)\n    {\n#ifdef G_OS_UNIX\n      if (g_unix_socket_address_abstract_names_supported ())\n        display = ":0";',
     '#ifdef __EMSCRIPTEN__\n'
     '  if (display == NULL)\n'
     '    display = ":wasm";\n'
     '  if (g_str_equal (display, ":wasm"))\n'
     '    {\n'
     '      /* only ever used through G_IO_STREAM () */\n'
     '      connection = (GSocketConnection *) broadway_wasm_client_stream (error);\n'
     '      if (connection == NULL)\n'
     '        return NULL;\n'
     '      goto connected;\n'
     '    }\n'
     '#endif\n'
     '  if (display == NULL)\n    {\n#ifdef G_OS_UNIX\n      if (g_unix_socket_address_abstract_names_supported ())\n        display = ":0";'),
    ('  if (connection == NULL)\n    return NULL;\n\n  server = g_object_new (GDK_TYPE_BROADWAY_SERVER, NULL);',
     '  if (connection == NULL)\n    return NULL;\n\n'
     '#ifdef __EMSCRIPTEN__\n'
     ' connected:\n'
     '#endif\n'
     '  server = g_object_new (GDK_TYPE_BROADWAY_SERVER, NULL);'),
    # a reply wait runs the daemon instead of blocking the browser thread
    ('static void\nread_some_input_blocking (GdkBroadwayServer *server)\n{\n',
     '#ifdef __EMSCRIPTEN__\n'
     'static void read_some_input_nonblocking (GdkBroadwayServer *server);\n\n'
     'static void\n'
     'read_some_input_blocking (GdkBroadwayServer *server)\n'
     '{\n'
     '  gsize before = server->recv_buffer_size;\n'
     '  int idle_pumps = 0;\n\n'
     '  while (TRUE)\n'
     '    {\n'
     '      read_some_input_nonblocking (server);\n'
     '      if (server->recv_buffer_size > before)\n'
     '        return;\n'
     '      if (broadway_wasm_pump_daemon ())\n'
     '        idle_pumps = 0;\n'
     '      else if (++idle_pumps > 64)\n'
     '        {\n'
     '          g_printerr ("Broadway daemon produced no reply\\n");\n'
     '          exit (1);\n'
     '        }\n'
     '    }\n'
     '}\n'
     '#else\n'
     'static void\nread_some_input_blocking (GdkBroadwayServer *server)\n{\n'),
    ('  server->recv_buffer_size += res;\n}\n\nstatic void\nread_some_input_nonblocking',
     '  server->recv_buffer_size += res;\n}\n#endif\n\nstatic void\nread_some_input_nonblocking'),
    # shared memory lives in the one linear memory
    ('map_named_shm (char *name, gsize size, gboolean *is_shm)\n{\n#ifdef G_OS_UNIX\n',
     'map_named_shm (char *name, gsize size, gboolean *is_shm)\n{\n'
     '#if defined(__EMSCRIPTEN__)\n'
     '  *is_shm = TRUE;\n'
     '  return broadway_wasm_shm_create (name, size);\n'
     '#elif defined(G_OS_UNIX)\n'),
    ('  BroadwayShmSurfaceData *data = _data;\n\n#ifdef G_OS_UNIX\n',
     '  BroadwayShmSurfaceData *data = _data;\n\n'
     '#if defined(__EMSCRIPTEN__)\n'
     '  broadway_wasm_shm_unmap (data->data);\n'
     '  broadway_wasm_shm_unlink (data->name);\n'
     '#elif defined(G_OS_UNIX)\n'),
]

DAEMON_HEADER = ('#ifdef __EMSCRIPTEN__\n'
                 '#include "broadway-wasm-host.h"\n'
                 '/* daemon sources belong to the daemon GMainContext */\n'
                 '#define g_idle_add_full broadway_wasm_daemon_idle_add_full\n'
                 '#endif\n')

SERVER = [
    ('#include "broadway-output.h"\n',
     '#include "broadway-output.h"\n' + DAEMON_HEADER),
    ('  g_object_unref (request->socket_connection);\n',
     '#ifdef __EMSCRIPTEN__\n'
     '  g_clear_object (&request->socket_connection);\n'
     '#else\n'
     '  g_object_unref (request->socket_connection);\n'
     '#endif\n'),
    ('  socket = g_socket_connection_get_socket (request->socket_connection);\n'
     '  setsockopt (g_socket_get_fd (socket), IPPROTO_TCP,\n'
     '\t      TCP_NODELAY, (char *) &flag, sizeof(int));\n',
     '#ifdef __EMSCRIPTEN__\n'
     '  if (request->socket_connection != NULL)\n'
     '#endif\n'
     '    {\n'
     '  socket = g_socket_connection_get_socket (request->socket_connection);\n'
     '  setsockopt (g_socket_get_fd (socket), IPPROTO_TCP,\n'
     '\t      TCP_NODELAY, (char *) &flag, sizeof(int));\n'
     '    }\n'),
    ('  g_source_attach (input->source, NULL);\n',
     '#ifdef __EMSCRIPTEN__\n'
     '  g_source_attach (input->source, g_main_context_get_thread_default ());\n'
     '#else\n'
     '  g_source_attach (input->source, NULL);\n'
     '#endif\n'),
    ('map_named_shm (char *name, gsize size)\n{\n#ifdef G_OS_UNIX\n',
     'map_named_shm (char *name, gsize size)\n{\n'
     '#if defined(__EMSCRIPTEN__)\n'
     '  return broadway_wasm_shm_open (name, size);\n'
     '#elif defined(G_OS_UNIX)\n'),
    ('  ShmSurfaceData *data = _data;\n#ifdef G_OS_UNIX\n',
     '  ShmSurfaceData *data = _data;\n'
     '#if defined(__EMSCRIPTEN__)\n'
     '  broadway_wasm_shm_unmap (data->data);\n'
     '#elif defined(G_OS_UNIX)\n'),
    # a menu is transient for the window it opened from, and the click that
    # opened it focused that window. Keys are stamped with the focused window,
    # and GDK Broadway's keyboard grab never reaches the server, so Return
    # closed the panel button instead of activating the menu item. The menu
    # becomes the key window: keys go to it while the focus stays put, as an
    # X11 keyboard grab redirects keys with only grab-mode focus events, which
    # GDK does not count as a focus loss. Moving the focus itself sent the
    # window the popup is transient for a focus-out: GtkEntry then popped
    # down its completion popup and lost the inline completion's selection,
    # so "xf" typed into xfce4-appfinder gave "xff" (gtk_entry_focus_out ()).
    # The menu takes the keys with a pointer grab, not merely by mapping: a
    # tooltip is also a transient temp window but never grabs, and giving it
    # the keys on map moved the keyboard to the panel while the pointer
    # rested on a panel button (typing in xfce4-terminal stopped mid-line,
    # smoke-vibeos-native step 2). A popup menu grabs on its own window after
    # it maps (gtk_menu_popup_internal ()); a menu bar's menu maps while the
    # menu bar's window, the one it is transient for, holds the grab.
    ('  gint32 focused_window_id; /* -1 => none */\n',
     '  gint32 focused_window_id; /* -1 => none */\n'
     '#ifdef __EMSCRIPTEN__\n'
     '  gint32 key_window_id; /* 0 => keys go to focused_window_id */\n'
     '#endif\n'),
    ('G_DEFINE_TYPE (BroadwayServer, broadway_server, G_TYPE_OBJECT)\n',
     'G_DEFINE_TYPE (BroadwayServer, broadway_server, G_TYPE_OBJECT)\n\n'
     '#ifdef __EMSCRIPTEN__\n'
     'static void\n'
     'broadway_server_set_key_window (BroadwayServer *server, gint32 id)\n'
     '{\n'
     '  if (server->key_window_id == id)\n'
     '    return;\n'
     '  server->key_window_id = id;\n'
     '}\n'
     '#endif\n'),
    ('    msg.key.window_id = server->focused_window_id;\n',
     '#ifdef __EMSCRIPTEN__\n'
     '    msg.key.window_id = server->key_window_id > 0 ? server->key_window_id\n'
     '                                                  : server->focused_window_id;\n'
     '#else\n'
     '    msg.key.window_id = server->focused_window_id;\n'
     '#endif\n'),
    ('  window->visible = TRUE;\n\n  if (server->output)\n',
     '  window->visible = TRUE;\n\n'
     '#ifdef __EMSCRIPTEN__\n'
     '  if (window->is_temp && window->transient_for > 0\n'
     '      && server->pointer_grab_window_id == window->transient_for)\n'
     '    broadway_server_set_key_window (server, id);\n'
     '#endif\n\n'
     '  if (server->output)\n'),
    ('  server->pointer_grab_time = time_;\n',
     '  server->pointer_grab_time = time_;\n\n'
     '#ifdef __EMSCRIPTEN__\n'
     '  {\n'
     '    BroadwayWindow *grab_window = g_hash_table_lookup (server->id_ht, GINT_TO_POINTER (id));\n\n'
     '    if (grab_window != NULL && grab_window->visible\n'
     '        && grab_window->is_temp && grab_window->transient_for > 0)\n'
     '      broadway_server_set_key_window (server, id);\n'
     '  }\n'
     '#endif\n'),
    # a submenu hands the keys back to the menu it opened from; the last
    # menu hands them back to the focused window
    ('  window->visible = FALSE;\n\n  if (server->mouse_in_toplevel_id == id)\n',
     '  window->visible = FALSE;\n\n'
     '#ifdef __EMSCRIPTEN__\n'
     '  if (server->key_window_id == id)\n'
     '    {\n'
     '      BroadwayWindow *parent = g_hash_table_lookup (server->id_ht,\n'
     '                                                    GINT_TO_POINTER (window->transient_for));\n\n'
     '      broadway_server_set_key_window (server, (parent != NULL && parent->is_temp && parent->visible)\n'
     '                                              ? parent->id : 0);\n'
     '    }\n'
     '#endif\n\n'
     '  if (server->mouse_in_toplevel_id == id)\n'),
    ('  if (server->pointer_grab_window_id == id)\n'
     '    server->pointer_grab_window_id = -1;\n\n'
     '  if (server->output)\n'
     '    broadway_output_destroy_surface (server->output,\n',
     '  if (server->pointer_grab_window_id == id)\n'
     '    server->pointer_grab_window_id = -1;\n\n'
     '#ifdef __EMSCRIPTEN__\n'
     '  if (server->key_window_id == id)\n'
     '    broadway_server_set_key_window (server, 0);\n'
     '#endif\n\n'
     '  if (server->output)\n'
     '    broadway_output_destroy_surface (server->output,\n'),
    ('      if (toplevel)\n\t*toplevel = server->future_mouse_in_toplevel;\n      return;\n',
     '      if (toplevel)\n\t*toplevel = server->future_mouse_in_toplevel;\n\n'
     '#ifdef __EMSCRIPTEN__\n'
     '      /* With no toplevel under the pointer (it is on an HTML window or\n'
     '       * the page has not seen it yet) GDK falls back to the root window\n'
     '       * and looks up the GTK window at these coordinates, which start at\n'
     '       * 0,0 and stay at the last canvas position. GTK\'s tooltip query\n'
     '       * then showed the tooltip of the panel button at the page corner\n'
     '       * right after boot, and kept it up with the pointer elsewhere.\n'
     '       * A point outside every window makes the lookup find nothing,\n'
     '       * as X11 reports no child window there. */\n'
     '      if (server->future_mouse_in_toplevel == 0)\n'
     '\t{\n'
     '\t  if (root_x)\n'
     '\t    *root_x = -100000;\n'
     '\t  if (root_y)\n'
     '\t    *root_y = -100000;\n'
     '\t}\n'
     '#endif\n'
     '      return;\n'),
]

SERVER_APPEND = '''
#ifdef __EMSCRIPTEN__
/* vibeOS wasm: the same server object broadway_server_new () creates, with
 * no listening socket, and the non-TLS body of handle_incoming_connection ()
 * for a browser byte stream that has no GSocket underneath. */
BroadwayServer *
broadway_server_new_wasm (void)
{
  return g_object_new (BROADWAY_TYPE_SERVER, NULL);
}

void
broadway_server_wasm_accept_browser (BroadwayServer *server,
                                     GIOStream      *stream)
{
  HttpRequest *request;
  GInputStream *in;

  request = g_new0 (HttpRequest, 1);
  request->socket_connection = NULL;
  request->server = server;
  request->request = g_string_new ("");
  request->connection = g_object_ref (stream);

  in = g_io_stream_get_input_stream (request->connection);

  request->data = g_data_input_stream_new (in);
  g_filter_input_stream_set_close_base_stream (G_FILTER_INPUT_STREAM (request->data), FALSE);
  g_data_input_stream_set_newline_type (request->data, G_DATA_STREAM_NEWLINE_TYPE_ANY);

  g_data_input_stream_read_line_async (request->data, 0, NULL,
				       (GAsyncReadyCallback)got_http_request_line, request);
}
#endif
'''

DAEMON = [
    ('#include "broadway-server.h"\n',
     '#include "broadway-server.h"\n' + DAEMON_HEADER),
    # a partial request left in the buffer spun forever; wait for more bytes
    ('\t      remaining -= size;\n\t      buffer += size;\n\t    }\n\t}\n',
     '\t      remaining -= size;\n\t      buffer += size;\n\t    }\n'
     '#ifdef __EMSCRIPTEN__\n'
     '\t  else\n'
     '\t    break;\n'
     '#endif\n'
     '\t}\n'),
    ('int\nmain (int argc, char *argv[])\n',
     '#ifdef __EMSCRIPTEN__\n'
     '#define main broadwayd_upstream_main\n'
     '#endif\n'
     'int\nmain (int argc, char *argv[])\n'),
    # GDK ends a pointer grab at the first event whose serial reaches the
    # serial in this reply (gdk_broadway_device_ungrab ()), and broadwayd
    # gives every event the client's own request serial
    # (get_client_serial ()). Upstream replies with the daemon's output
    # serial, a count of every client's drawing, so the grab outlived the
    # ungrab until the client had sent that many requests. With a drag's
    # grab (owner_events FALSE) every click on the program went to the drag
    # window: Thunar ignored all input after a file drag. The ungrab request
    # is mapped to the ungrab message's daemon serial, so its own client
    # serial is the one the browser's next events map to.
    ('      reply_ungrab_pointer.status =\n'
     '\tbroadway_server_ungrab_pointer (server,\n'
     '\t\t\t\t\trequest->ungrab_pointer.time_);\n',
     '      reply_ungrab_pointer.status =\n'
     '\tbroadway_server_ungrab_pointer (server,\n'
     '\t\t\t\t\trequest->ungrab_pointer.time_);\n'
     '#ifdef __EMSCRIPTEN__\n'
     '      if (reply_ungrab_pointer.status != 0)\n'
     '\treply_ungrab_pointer.status = request->base.serial;\n'
     '#endif\n'),
]

DAEMON_APPEND = '''
#ifdef __EMSCRIPTEN__
/* vibeOS wasm: what main () does after parsing options, minus the
 * listening socket, plus the "incoming" handlers for in-process streams. */
void
broadway_wasm_daemon_start (void)
{
  if (server == NULL)
    server = broadway_server_new_wasm ();
}

void
broadway_wasm_daemon_accept_client (GIOStream *stream)
{
  /* incoming_client () only uses the connection through G_IO_STREAM () */
  incoming_client (NULL, (GSocketConnection *) stream, NULL);
}

void
broadway_wasm_daemon_accept_browser (GIOStream *stream)
{
  broadway_server_wasm_accept_browser (server, stream);
}
#endif
'''


# ---------------------------------------------------------------------------
# vibeOS toplevel registry (appended section; the edits and pins above are
# unchanged). Owned by wasm/xfce/build-xfce-deps.sh and wasm/xfce/xfw-broadway/.
#
# Extends the Broadway protocol so one client (libxfce4windowing's Broadway
# backend) can list and control every client's toplevels: GDK clients
# publish title, application id, icon and state; broadwayd keeps a registry,
# answers BROADWAY_REQUEST_WATCH_TOPLEVELS with a snapshot plus change
# notifications, and executes BROADWAY_REQUEST_TOPLEVEL_ACTION. The wire
# format is in wasm/xfce/xfw-broadway/broadway-toplevel-protocol.h, which is
# copied next to the patched files. Every addition is backward compatible
# (see that header) and needs no __EMSCRIPTEN__ guard. Large fragments live
# in wasm/xfce/xfw-broadway/*.inc.c and are appended verbatim.
#
# The daemon edits (broadwayd.c, broadway-server.c) and the client senders
# (gdkbroadway-server.c) only reference code inside the same three files,
# so a link that compiles just those three still resolves. The two extra
# GDK files (gdkwindow-broadway.c, gdkeventsource.c) are written for links
# that replace libgdk-3.a's members with them (xfw-broadway/build-xfw-broadway.sh).
# ---------------------------------------------------------------------------

TOPLEVEL_PINS = {
    'gdk/broadway/gdkwindow-broadway.c': '3f41cd538d06bb921bbf510dc0937c3ac139d77608ab6053ef0d913cf686ffe1',
    'gdk/broadway/gdkeventsource.c': '0c24f5ef5618dece70a5e0ef6ad89cb8b19e5fa2c6382384e4463a7bc8328b76',
}

TOPLEVEL_DIR = pathlib.Path(__file__).resolve().parent.parent / 'xfw-broadway'
TOPLEVEL_HEADER = 'broadway-toplevel-protocol.h'

TOPLEVEL_CLIENT = [
    ('#include "gdkprivate-broadway.h"\n',
     '#include "gdkprivate-broadway.h"\n'
     '#include "broadway-toplevel-protocol.h"\n'),
]

TOPLEVEL_SERVER = [
    ('static void broadway_server_resync_windows (BroadwayServer *server);\n',
     '#define BROADWAY_TOPLEVELS_DAEMON 1\n'
     '#include "broadway-toplevel-protocol.h"\n\n'
     'static guint32 broadway_screen_scale = 1;\n'
     'static gsize broadway_input_payload_len;\n\n'
     'static void broadway_server_resync_windows (BroadwayServer *server);\n'),
    # screen scale: parse_input_message () gets no length, and an upstream
    # broadway.js sends 'd' with two values
    ('            parse_input_message (input, data);\n',
     '            broadway_input_payload_len = payload_len;\n'
     '            parse_input_message (input, data);\n'),
    ('    msg.screen_resize_notify.height = ntohl (*p++);\n',
     '    msg.screen_resize_notify.height = ntohl (*p++);\n'
     '    if (broadway_input_payload_len >= 6 * sizeof (guint32))\n'
     '      {\n'
     '        /* CLAMP () evaluates its argument more than once */\n'
     '        guint32 scale = ntohl (*p++);\n\n'
     '        scale = CLAMP (scale, 1, BROADWAY_SCREEN_SCALE_MAX);\n'
     '        if (scale != broadway_screen_scale)\n'
     '          {\n'
     '            broadway_screen_scale = scale;\n'
     '            broadway_toplevels_server_notify (0, BROADWAY_TOPLEVELS_CHANGED_SCALE);\n'
     '          }\n'
     '      }\n'),
    # a scaled surface is larger than the window, and one drawn before a
    # scale change arrives at the old scale: the buffer has the surface's size
    ('  g_assert (window->width == cairo_image_surface_get_width (surface));\n'
     '  g_assert (window->height == cairo_image_surface_get_height (surface));\n\n'
     '  buffer = broadway_buffer_create (window->width, window->height,\n',
     '  buffer = broadway_buffer_create (cairo_image_surface_get_width (surface),\n'
     '                                   cairo_image_surface_get_height (surface),\n'),
    # x/y reported by the browser after a move
    ('\twindow->x = message->configure_notify.x;\n'
     '\twindow->y = message->configure_notify.y;\n',
     '\twindow->x = message->configure_notify.x;\n'
     '\twindow->y = message->configure_notify.y;\n'
     '\tbroadway_toplevels_server_notify (window->id, BROADWAY_TOPLEVELS_CHANGED_GEOMETRY);\n'),
    ('    server->root->height = message->screen_resize_notify.height;\n',
     '    server->root->height = message->screen_resize_notify.height;\n'
     '    broadway_toplevels_server_notify (0, BROADWAY_TOPLEVELS_CHANGED_SCREEN);\n'),
    ('  server->toplevels = g_list_remove (server->toplevels, window);\n'
     '  server->toplevels = g_list_append (server->toplevels, window);\n',
     '  server->toplevels = g_list_remove (server->toplevels, window);\n'
     '  server->toplevels = g_list_append (server->toplevels, window);\n'
     '  broadway_toplevels_server_notify (id, BROADWAY_TOPLEVELS_CHANGED_STACKING);\n'),
    ('  server->toplevels = g_list_remove (server->toplevels, window);\n'
     '  server->toplevels = g_list_prepend (server->toplevels, window);\n',
     '  server->toplevels = g_list_remove (server->toplevels, window);\n'
     '  server->toplevels = g_list_prepend (server->toplevels, window);\n'
     '  broadway_toplevels_server_notify (id, BROADWAY_TOPLEVELS_CHANGED_STACKING);\n'),
    # the page puts the keyboard on the panel canvas while a menu holds the
    # keys (gtkWm.ts, replyStacking), which it learns from the active window
    # dropping to 0 (broadway_server_toplevel_focused ())
    ('  server->key_window_id = id;\n}\n',
     '  server->key_window_id = id;\n'
     '  broadway_toplevels_server_notify (server->focused_window_id, BROADWAY_TOPLEVELS_CHANGED_FOCUS);\n'
     '}\n'),
    ('  /* Keep track of the new focused window */\n'
     '  server->focused_window_id = new_focused_window;\n',
     '  /* Keep track of the new focused window */\n'
     '  server->focused_window_id = new_focused_window;\n'
     '  broadway_toplevels_server_notify (focus_msg.focus.old_id, BROADWAY_TOPLEVELS_CHANGED_FOCUS);\n'
     '  broadway_toplevels_server_notify (new_focused_window, BROADWAY_TOPLEVELS_CHANGED_FOCUS);\n'),
    # a click on a dock or desktop window neither raises nor focuses it, as
    # under an EWMH window manager: the panel's tasklist must still see the
    # window it was asked to minimize as the active one
    ('    if (message->base.type == BROADWAY_EVENT_BUTTON_PRESS &&\n'
     '        server->focused_window_id != message->pointer.mouse_window_id &&\n'
     '        server->pointer_grab_window_id == -1)\n',
     '    if (message->base.type == BROADWAY_EVENT_BUTTON_PRESS &&\n'
     '        server->focused_window_id != message->pointer.mouse_window_id &&\n'
     '        server->pointer_grab_window_id == -1 &&\n'
     '        broadway_toplevels_server_takes_click_focus (message->pointer.mouse_window_id))\n'),
    ('    if (message->touch.touch_type == 0 && message->touch.is_emulated &&\n'
     '        server->focused_window_id != message->touch.event_window_id)\n',
     '    if (message->touch.touch_type == 0 && message->touch.is_emulated &&\n'
     '        server->focused_window_id != message->touch.event_window_id &&\n'
     '        broadway_toplevels_server_takes_click_focus (message->touch.event_window_id))\n'),
]

TOPLEVEL_DAEMON = [
    # Route window-specific events to their owner. The browser emits
    # separate leave and enter messages, each with its own target.
    ('  memcpy (&reply_event.msg, message, size);\n',
     '  memcpy (&reply_event.msg, message, size);\n'
     '#ifdef __EMSCRIPTEN__\n'
     '  guint32 target = 0;\n'
     '  if (client_id == -1)\n'
     '    switch (message->base.type)\n'
     '      {\n'
     '      case BROADWAY_EVENT_ENTER:\n'
     '      case BROADWAY_EVENT_LEAVE:\n'
     '      case BROADWAY_EVENT_POINTER_MOVE:\n'
     '      case BROADWAY_EVENT_BUTTON_PRESS:\n'
     '      case BROADWAY_EVENT_BUTTON_RELEASE:\n'
     '      case BROADWAY_EVENT_SCROLL:\n'
     '        target = message->pointer.event_window_id;\n'
     '        break;\n'
     '      case BROADWAY_EVENT_TOUCH:\n'
     '        target = message->touch.event_window_id;\n'
     '        break;\n'
     '      case BROADWAY_EVENT_KEY_PRESS:\n'
     '      case BROADWAY_EVENT_KEY_RELEASE:\n'
     '        target = message->key.window_id;\n'
     '        break;\n'
     '      case BROADWAY_EVENT_CONFIGURE_NOTIFY:\n'
     '        target = message->configure_notify.id;\n'
     '        break;\n'
     '      case BROADWAY_EVENT_DELETE_NOTIFY:\n'
     '        target = message->delete_notify.id;\n'
     '        break;\n'
     '      default:\n'
     '        break;\n'
     '      }\n'
     '#endif\n'),
    ('      if (client_id == -1 ||\n\t  client->id == client_id)\n',
     '#ifdef __EMSCRIPTEN__\n'
     '      if (target != 0 && !g_list_find (client->windows, GUINT_TO_POINTER (target)))\n'
     '        continue;\n'
     '#endif\n'
     '      if (client_id == -1 ||\n\t  client->id == client_id)\n'),
    ('} BroadwayClient;\n',
     '} BroadwayClient;\n\n'
     '#define BROADWAY_TOPLEVELS_DAEMON 1\n'
     '#include "broadway-toplevel-protocol.h"\n'
     'static void toplevels_window_created (BroadwayClient *client, guint32 id, gboolean is_temp);\n'
     'static void toplevels_window_destroyed (guint32 id);\n'
     'static void toplevels_window_changed (guint32 id);\n'
     'static void toplevels_client_gone (BroadwayClient *client);\n'
     'static void toplevels_handle_request (BroadwayClient *client, BroadwayRequest *request);\n'
     'static void toplevels_send_screen_scale (gint32 client_id, gboolean always);\n'),
    ('  broadway_events_got_input (&ev,\n\t\t\t     client->id);\n\n  return TRUE;\n',
     '  broadway_events_got_input (&ev,\n\t\t\t     client->id);\n'
     '  toplevels_send_screen_scale (client->id, FALSE);\n\n'
     '  return TRUE;\n'),
    ('  for (l = client->windows; l != NULL; l = l->next)\n'
     '    broadway_server_destroy_window (server,\n'
     '\t\t\t\t    GPOINTER_TO_UINT (l->data));\n',
     '  for (l = client->windows; l != NULL; l = l->next)\n'
     '    {\n'
     '    broadway_server_destroy_window (server,\n'
     '\t\t\t\t    GPOINTER_TO_UINT (l->data));\n'
     '      toplevels_window_destroyed (GPOINTER_TO_UINT (l->data));\n'
     '    }\n'),
    ('  broadway_server_flush (server);\n\n  client_free (client);\n',
     '  broadway_server_flush (server);\n\n'
     '  toplevels_client_gone (client);\n'
     '  client_free (client);\n'),
    ('\tg_list_prepend (client->windows,\n'
     '\t\t\tGUINT_TO_POINTER (reply_new_window.id));\n',
     '\tg_list_prepend (client->windows,\n'
     '\t\t\tGUINT_TO_POINTER (reply_new_window.id));\n'
     '      toplevels_window_created (client, reply_new_window.id, request->new_window.is_temp);\n'),
    ('      broadway_server_destroy_window (server, request->destroy_window.id);\n',
     '      broadway_server_destroy_window (server, request->destroy_window.id);\n'
     '      toplevels_window_destroyed (request->destroy_window.id);\n'),
    ('      broadway_server_window_show (server, request->show_window.id);\n',
     '      broadway_server_window_show (server, request->show_window.id);\n'
     '      toplevels_window_changed (request->show_window.id);\n'),
    ('      broadway_server_window_hide (server, request->hide_window.id);\n',
     '      broadway_server_window_hide (server, request->hide_window.id);\n'
     '      toplevels_window_changed (request->hide_window.id);\n'),
    ('\t\t\t\t\t\trequest->set_transient_for.parent);\n',
     '\t\t\t\t\t\trequest->set_transient_for.parent);\n'
     '      toplevels_window_changed (request->set_transient_for.id);\n'),
    ('\t\t\t\t\t  request->move_resize.height);\n',
     '\t\t\t\t\t  request->move_resize.height);\n'
     '      toplevels_window_changed (request->move_resize.id);\n'),
    ('\t\t\t\t\t     request->set_modal_hint.modal_hint);\n',
     '\t\t\t\t\t     request->set_modal_hint.modal_hint);\n'
     '      toplevels_window_changed (request->set_modal_hint.id);\n'),
    ('    default:\n      g_warning ("Unknown request of type %d", request->base.type);\n',
     '    case BROADWAY_REQUEST_SET_TITLE:\n'
     '    case BROADWAY_REQUEST_SET_APP_ID:\n'
     '    case BROADWAY_REQUEST_SET_ICON:\n'
     '    case BROADWAY_REQUEST_SET_TOPLEVEL_STATE:\n'
     '    case BROADWAY_REQUEST_WATCH_TOPLEVELS:\n'
     '    case BROADWAY_REQUEST_TOPLEVEL_ACTION:\n'
     '      toplevels_handle_request (client, request);\n'
     '      break;\n'
     '    default:\n      g_warning ("Unknown request of type %d", request->base.type);\n'),
    # icons and long titles exceed the 4 KiB default buffer; a request that
    # cannot fit would make the fill return 0 and drop the client
    ('  client->in = (GBufferedInputStream *)g_buffered_input_stream_new (input);\n',
     '  client->in = (GBufferedInputStream *)g_buffered_input_stream_new (input);\n'
     '  g_buffered_input_stream_set_buffer_size (client->in, 64 * 1024);\n'),
    ('    case BROADWAY_EVENT_FOCUS:\n      return sizeof (BroadwayInputFocusMsg);\n',
     '    case BROADWAY_EVENT_FOCUS:\n      return sizeof (BroadwayInputFocusMsg);\n'
     '    case BROADWAY_EVENT_WM_REQUEST:\n      return sizeof (BroadwayInputWmRequest);\n'
     '    case BROADWAY_EVENT_SCREEN_SCALE:\n      return sizeof (BroadwayInputScreenScale);\n'),
]

TOPLEVEL_WINDOW = [
    ('static const cairo_user_data_key_t gdk_broadway_cairo_key;\n',
     'static const cairo_user_data_key_t gdk_broadway_cairo_key;\n\n'
     '#include "broadway-toplevel-protocol.h"\n'
     'static void broadway_toplevel_publish_state (GdkWindow *window);\n'
     'static void broadway_toplevel_set_flag (GdkWindow *window, guint32 flag, gboolean setting);\n'
     'static void broadway_toplevel_publish_identity (GdkWindow *window);\n'
     'static void broadway_toplevel_publish_title (GdkWindow *window, const gchar *title);\n'
     'static void broadway_toplevel_publish_icon (GdkWindow *window, GList *pixbufs);\n'
     'static void broadway_toplevel_iconify (GdkWindow *window);\n'
     'static void broadway_toplevel_deiconify (GdkWindow *window);\n'
     'static void broadway_toplevel_fullscreen (GdkWindow *window);\n'
     'static void broadway_toplevel_unfullscreen (GdkWindow *window);\n'
     'static void queue_flush (GdkWindow *window);\n'
     'static cairo_surface_t *broadway_window_create_surface (GdkWindow *window);\n'
     'static gint broadway_window_get_scale_factor (GdkWindow *window);\n'),
    # surfaces at the screen scale (BROADWAY_EVENT_SCREEN_SCALE)
    ('      impl->surface = _gdk_broadway_server_create_surface (gdk_window_get_width (impl->wrapper),\n'
     '\t\t\t\t\t\t\t   gdk_window_get_height (impl->wrapper));\n',
     '      impl->surface = broadway_window_create_surface (impl->wrapper);\n'),
    ('    impl->surface = _gdk_broadway_server_create_surface (w, h);\n',
     '    impl->surface = broadway_window_create_surface (impl->wrapper);\n'),
    ('  impl_class->get_drag_protocol = _gdk_broadway_window_get_drag_protocol;\n',
     '  impl_class->get_drag_protocol = _gdk_broadway_window_get_drag_protocol;\n'
     '  impl_class->get_scale_factor = broadway_window_get_scale_factor;\n'),
    # gdk_window_new () passes the title and type hint of a GtkWindow as
    # attributes, which upstream Broadway ignores (X11 applies them here)
    ('  broadway_display->toplevels = g_list_prepend (broadway_display->toplevels, impl);\n',
     '  broadway_display->toplevels = g_list_prepend (broadway_display->toplevels, impl);\n'
     '  broadway_toplevel_publish_identity (window);\n'
     '  if (attributes_mask & GDK_WA_TYPE_HINT)\n'
     '    g_object_set_data (G_OBJECT (window), "vibeos-broadway-type-hint",\n'
     '                       GUINT_TO_POINTER (attributes->type_hint));\n'
     '  broadway_toplevel_publish_title (window, (attributes_mask & GDK_WA_TITLE) && attributes->title != NULL\n'
     '                                           ? attributes->title : g_get_application_name ());\n'),
    # show: mapping a mapped, minimized window restores it (X11 semantics);
    # a window minimized before its first map stays minimized and hidden
    ('  broadway_display = GDK_BROADWAY_DISPLAY (gdk_window_get_display (window));\n'
     '  if (_gdk_broadway_server_window_show (broadway_display->server, impl->id))\n'
     '    queue_flush (window);\n',
     '  broadway_display = GDK_BROADWAY_DISPLAY (gdk_window_get_display (window));\n'
     '  if (already_mapped && (window->state & GDK_WINDOW_STATE_ICONIFIED))\n'
     '    gdk_synthesize_window_state (window, GDK_WINDOW_STATE_ICONIFIED, 0);\n'
     '  broadway_toplevel_publish_state (window);\n'
     '  if (window->state & GDK_WINDOW_STATE_ICONIFIED)\n'
     '    return;\n'
     '  if (_gdk_broadway_server_window_show (broadway_display->server, impl->id))\n'
     '    queue_flush (window);\n'),
    ('  impl = GDK_WINDOW_IMPL_BROADWAY (window->impl);\n'
     '  impl->visible = FALSE;\n',
     '  impl = GDK_WINDOW_IMPL_BROADWAY (window->impl);\n'
     '  impl->visible = FALSE;\n'
     '  broadway_toplevel_publish_state (window);\n'),
    ('gdk_broadway_window_set_type_hint (GdkWindow        *window,\n'
     '\t\t\t\t   GdkWindowTypeHint hint)\n{\n}\n',
     'gdk_broadway_window_set_type_hint (GdkWindow        *window,\n'
     '\t\t\t\t   GdkWindowTypeHint hint)\n{\n'
     '  g_object_set_data (G_OBJECT (window), "vibeos-broadway-type-hint", GUINT_TO_POINTER (hint));\n'
     '  broadway_toplevel_publish_state (window);\n'
     '}\n'),
    ('gdk_broadway_window_get_type_hint (GdkWindow *window)\n{\n'
     '  return GDK_WINDOW_TYPE_HINT_NORMAL;\n}\n',
     'gdk_broadway_window_get_type_hint (GdkWindow *window)\n{\n'
     '  return GPOINTER_TO_UINT (g_object_get_data (G_OBJECT (window), "vibeos-broadway-type-hint"));\n}\n'),
    ('\t\t\t\t\t   gboolean   skips_taskbar)\n{\n}\n',
     '\t\t\t\t\t   gboolean   skips_taskbar)\n{\n'
     '  broadway_toplevel_set_flag (window, BROADWAY_TOPLEVEL_STATE_SKIP_TASKBAR, skips_taskbar);\n}\n'),
    ('\t\t\t\t\t gboolean   skips_pager)\n{\n}\n',
     '\t\t\t\t\t gboolean   skips_pager)\n{\n'
     '  broadway_toplevel_set_flag (window, BROADWAY_TOPLEVEL_STATE_SKIP_PAGER, skips_pager);\n}\n'),
    ('\t\t\t\t      gboolean   urgent)\n{\n}\n',
     '\t\t\t\t      gboolean   urgent)\n{\n'
     '  broadway_toplevel_set_flag (window, BROADWAY_TOPLEVEL_STATE_URGENT, urgent);\n}\n'),
    ('gdk_broadway_window_set_title (GdkWindow   *window,\n'
     '\t\t\t       const gchar *title)\n{\n}\n',
     'gdk_broadway_window_set_title (GdkWindow   *window,\n'
     '\t\t\t       const gchar *title)\n{\n'
     '  broadway_toplevel_publish_title (window, title);\n}\n'),
    ('gdk_broadway_window_set_icon_list (GdkWindow *window,\n'
     '\t\t\t\t   GList     *pixbufs)\n{\n}\n',
     'gdk_broadway_window_set_icon_list (GdkWindow *window,\n'
     '\t\t\t\t   GList     *pixbufs)\n{\n'
     '  broadway_toplevel_publish_icon (window, pixbufs);\n}\n'),
    ('gdk_broadway_window_iconify (GdkWindow *window)\n{\n'
     '  if (GDK_WINDOW_DESTROYED (window) ||\n'
     '      !WINDOW_IS_TOPLEVEL_OR_FOREIGN (window))\n'
     '    return;\n}\n',
     'gdk_broadway_window_iconify (GdkWindow *window)\n{\n'
     '  if (GDK_WINDOW_DESTROYED (window) ||\n'
     '      !WINDOW_IS_TOPLEVEL_OR_FOREIGN (window))\n'
     '    return;\n'
     '  broadway_toplevel_iconify (window);\n}\n'),
    ('gdk_broadway_window_deiconify (GdkWindow *window)\n{\n'
     '  if (GDK_WINDOW_DESTROYED (window) ||\n'
     '      !WINDOW_IS_TOPLEVEL_OR_FOREIGN (window))\n'
     '    return;\n}\n',
     'gdk_broadway_window_deiconify (GdkWindow *window)\n{\n'
     '  if (GDK_WINDOW_DESTROYED (window) ||\n'
     '      !WINDOW_IS_TOPLEVEL_OR_FOREIGN (window))\n'
     '    return;\n'
     '  broadway_toplevel_deiconify (window);\n}\n'),
    ('  gdk_synthesize_window_state (window, 0, GDK_WINDOW_STATE_MAXIMIZED);\n',
     '  gdk_synthesize_window_state (window, 0, GDK_WINDOW_STATE_MAXIMIZED);\n'
     '  broadway_toplevel_publish_state (window);\n'),
    ('  gdk_synthesize_window_state (window, GDK_WINDOW_STATE_MAXIMIZED, 0);\n',
     '  gdk_synthesize_window_state (window, GDK_WINDOW_STATE_MAXIMIZED, 0);\n'
     '  broadway_toplevel_publish_state (window);\n'),
    ('gdk_broadway_window_fullscreen (GdkWindow *window)\n{\n'
     '  if (GDK_WINDOW_DESTROYED (window) ||\n'
     '      !WINDOW_IS_TOPLEVEL_OR_FOREIGN (window))\n'
     '    return;\n\n}\n',
     'gdk_broadway_window_fullscreen (GdkWindow *window)\n{\n'
     '  if (GDK_WINDOW_DESTROYED (window) ||\n'
     '      !WINDOW_IS_TOPLEVEL_OR_FOREIGN (window))\n'
     '    return;\n'
     '  broadway_toplevel_fullscreen (window);\n}\n'),
    ('gdk_broadway_window_unfullscreen (GdkWindow *window)\n{\n'
     '  if (GDK_WINDOW_DESTROYED (window) ||\n'
     '      !WINDOW_IS_TOPLEVEL_OR_FOREIGN (window))\n'
     '    return;\n\n}\n',
     'gdk_broadway_window_unfullscreen (GdkWindow *window)\n{\n'
     '  if (GDK_WINDOW_DESTROYED (window) ||\n'
     '      !WINDOW_IS_TOPLEVEL_OR_FOREIGN (window))\n'
     '    return;\n'
     '  broadway_toplevel_unfullscreen (window);\n}\n'),
]

TOPLEVEL_EVENTS = [
    ('#include "gdkinternals.h"\n',
     '#include "gdkinternals.h"\n'
     '#include "broadway-toplevel-protocol.h"\n\n'
     'void _gdk_broadway_window_handle_wm_request (GdkWindow                    *window,\n'
     '                                             const BroadwayInputWmRequest *request);\n'
     'void _gdk_broadway_display_set_scale (GdkDisplay *display, guint32 scale);\n'),
    ('  case BROADWAY_EVENT_FOCUS:\n'
     '    window = g_hash_table_lookup (display_broadway->id_ht, GINT_TO_POINTER (message->focus.old_id));\n',
     '  case BROADWAY_EVENT_WM_REQUEST:\n'
     '    window = g_hash_table_lookup (display_broadway->id_ht,\n'
     '                                  GINT_TO_POINTER (((BroadwayInputWmRequest *) message)->id));\n'
     '    if (window)\n'
     '      _gdk_broadway_window_handle_wm_request (window, (BroadwayInputWmRequest *) message);\n'
     '    break;\n\n'
     '  case BROADWAY_EVENT_SCREEN_SCALE:\n'
     '    _gdk_broadway_display_set_scale (display, ((BroadwayInputScreenScale *) message)->scale);\n'
     '    break;\n\n'
     '  case BROADWAY_EVENT_FOCUS:\n'
     '    window = g_hash_table_lookup (display_broadway->id_ht, GINT_TO_POINTER (message->focus.old_id));\n'),

    # The focus event also drives GtkWindow's is-active and the window state
    # drives GTK's :backdrop styling. Use the keyboard device for focus.
    ('\tevent->focus_change.in = FALSE;\n'
     '\tgdk_event_set_device (event, device_manager->core_pointer);\n'
     '\tgdk_event_set_seat (event, gdk_device_get_seat (device_manager->core_pointer));\n',
     '\tgdk_synthesize_window_state (window, GDK_WINDOW_STATE_FOCUSED, 0);\n'
     '\tevent->focus_change.in = FALSE;\n'
     '\tgdk_event_set_device (event, device_manager->core_keyboard);\n'
     '\tgdk_event_set_seat (event, gdk_device_get_seat (device_manager->core_keyboard));\n'),
    ('\tevent->focus_change.in = TRUE;\n'
     '\tgdk_event_set_device (event, device_manager->core_pointer);\n'
     '\tgdk_event_set_seat (event, gdk_device_get_seat (device_manager->core_pointer));\n',
     '\tgdk_synthesize_window_state (window, 0, GDK_WINDOW_STATE_FOCUSED);\n'
     '\tevent->focus_change.in = TRUE;\n'
     '\tgdk_event_set_device (event, device_manager->core_keyboard);\n'
     '\tgdk_event_set_seat (event, gdk_device_get_seat (device_manager->core_keyboard));\n'),
]


def toplevel_fragment(name):
    return (TOPLEVEL_DIR / name).read_text()


def apply_toplevels(root, out, client, server, daemon):
    """Applies the toplevel registry edits and writes the extra outputs."""
    extra = {}
    for rel, pin in TOPLEVEL_PINS.items():
        data = (root / rel).read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        if digest != pin:
            sys.exit(f'{rel}: SHA-256 {digest} does not match pin {pin}')
        extra[rel] = data.decode('utf-8')

    client = apply(client, TOPLEVEL_CLIENT, 'gdkbroadway-server.c (toplevels)') \
        + toplevel_fragment('gdkbroadway-server-toplevels.inc.c')
    server = apply(server, TOPLEVEL_SERVER, 'broadway-server.c (toplevels)') \
        + toplevel_fragment('broadway-server-toplevels.inc.c')
    daemon = apply(daemon, TOPLEVEL_DAEMON, 'broadwayd.c (toplevels)') \
        + toplevel_fragment('broadwayd-toplevels.inc.c')
    window = apply(extra['gdk/broadway/gdkwindow-broadway.c'], TOPLEVEL_WINDOW, 'gdkwindow-broadway.c') \
        + toplevel_fragment('gdkwindow-broadway-toplevels.inc.c')
    events = apply(extra['gdk/broadway/gdkeventsource.c'], TOPLEVEL_EVENTS, 'gdkeventsource.c')

    out.mkdir(parents=True, exist_ok=True)
    (out / TOPLEVEL_HEADER).write_text(toplevel_fragment(TOPLEVEL_HEADER))
    (out / 'gdkwindow-broadway.c').write_text(window)
    (out / 'gdkeventsource.c').write_text(events)
    return client, server, daemon


def apply(text, edits, label):
    for old, new in edits:
        count = text.count(old)
        if count != 1:
            sys.exit(f'{label}: anchor found {count} times, expected 1:\n{old[:120]!r}')
        text = text.replace(old, new)
    return text


# Selection ownership and conversion are independent of the toplevel protocol.
SELECTION_PINS = {
    'gdk/broadway/gdkselection-broadway.c': 'faa741a407597fe8855acb0f322daab5b00d4951f7f2719601801918bfd15529',
    'gdk/broadway/gdkproperty-broadway.c': '5cffc6d971299d866e4b393cb207734540ec49bf2721f26f97068a7303520e5f',
    'gtk/gtkselection.c': 'd8d0e7da46c4bb8160eceee3c9b98de9b342222135789e15795ea64acdfe1fef',
}


def apply_selection(root, out):
    sources = {}
    for rel, pin in SELECTION_PINS.items():
        data = (root / rel).read_bytes()
        if hashlib.sha256(data).hexdigest() != pin:
            sys.exit(f'{rel}: selection source does not match pin {pin}')
        sources[rel] = data.decode('utf-8')
    selection = sources['gdk/broadway/gdkselection-broadway.c']
    start = selection.index('typedef struct _OwnerInfo OwnerInfo;')
    end = selection.index('static gint\nmake_list', start)
    (out / 'gdkselection-broadway.c').write_text(
        selection[:start] + '#ifdef __EMSCRIPTEN__\n'
        + pathlib.Path(__file__).with_name('gdkselection-local.inc.c').read_text()
        + '#else\n' + selection[start:end] + '#endif\n\n' + selection[end:])

    prop = apply(sources['gdk/broadway/gdkproperty-broadway.c'], [
        ('#include <string.h>\n',
         '#include <string.h>\n'
         '#ifdef __EMSCRIPTEN__\n'
         'void vibeos_broadway_selection_change_property (GdkWindow *, GdkAtom, GdkAtom, gint, GdkPropMode, const guchar *, gint);\n'
         'void vibeos_broadway_selection_delete_property (GdkWindow *, GdkAtom);\n'
         '#endif\n'),
        ('  g_return_if_fail (!window || GDK_WINDOW_IS_BROADWAY (window));\n}\n\nvoid\n_gdk_broadway_window_delete_property',
         '  g_return_if_fail (!window || GDK_WINDOW_IS_BROADWAY (window));\n'
         '#ifdef __EMSCRIPTEN__\n'
         '  if (window) vibeos_broadway_selection_change_property (window, property, type, format, mode, data, nelements);\n'
         '#endif\n}\n\nvoid\n_gdk_broadway_window_delete_property'),
        ('_gdk_broadway_window_delete_property (GdkWindow *window,\n\t\t\t\t      GdkAtom    property)\n{\n  g_return_if_fail (!window || GDK_WINDOW_IS_BROADWAY (window));\n}',
         '_gdk_broadway_window_delete_property (GdkWindow *window,\n\t\t\t\t      GdkAtom    property)\n{\n'
         '  g_return_if_fail (!window || GDK_WINDOW_IS_BROADWAY (window));\n'
         '#ifdef __EMSCRIPTEN__\n'
         '  if (window) vibeos_broadway_selection_delete_property (window, property);\n'
         '#endif\n}'),
    ], 'gdkproperty-broadway.c (selection property)')
    (out / 'gdkproperty-broadway.c').write_text(prop)

    gtk = apply(sources['gtk/gtkselection.c'], [
        ('#undef DEBUG_SELECTION\n',
         '#undef DEBUG_SELECTION\n'
         '#ifdef __EMSCRIPTEN__\n'
         'gboolean vibeos_broadway_selection_is_shared (GdkDisplay *, GdkAtom);\n'
         '#endif\n'),
        ('  owner_window = gdk_selection_owner_get_for_display (display, selection);\n',
         '  owner_window = gdk_selection_owner_get_for_display (display, selection);\n'
         '#ifdef __EMSCRIPTEN__\n'
         '  /* Route even local CLIPBOARD conversions through the shared host. */\n'
         '  if (vibeos_broadway_selection_is_shared (display, selection))\n'
         '    owner_window = NULL;\n'
         '#endif\n'),
        ('  if (GDK_IS_BROADWAY_DISPLAY (display))\n  {\n      g_debug("gtk_selection_convert: disabled for broadway backend");',
         '  if (GDK_IS_BROADWAY_DISPLAY (display)\n'
         '#ifdef __EMSCRIPTEN__\n'
         '      && !vibeos_broadway_selection_is_shared (display, selection)\n'
         '#endif\n'
         '      )\n  {\n      g_debug("gtk_selection_convert: disabled for broadway backend");'),
    ], 'gtkselection.c (enable shared Broadway conversions)')
    (out / 'gtkselection.c').write_text(gtk)


# Pointer cursor state is per native surface. Keep this independent of the
# selection and toplevel patches, including its own pinned object/output TUs.
CURSOR_PINS = {
    'gdkcursor-broadway.c': '534647c7bae5e3ee69af7ee0ccc4972b81cdae8cec016dc5b5b2dde2c10c146c',
    'broadway.js': '736e9237b8f2a1b3cdc1d2b0d9ff11433f6d452a78ddd6e452acda17477f1064',
}


def cursor_include(role, gdk=False):
    return ('\n#ifdef __EMSCRIPTEN__\n'
            + ('#define VIBEOS_CURSOR_GDK\n' if gdk else '')
            + '#define VIBEOS_CURSOR_' + role + '\n'
            + '#include "broadway-cursor.inc.c"\n'
            + '#undef VIBEOS_CURSOR_' + role + '\n'
            + ('#undef VIBEOS_CURSOR_GDK\n' if gdk else '')
            + '#endif\n')


def apply_cursor(root, out, client, server, daemon):
    sources = {}
    for name, pin in CURSOR_PINS.items():
        raw = (root / 'gdk/broadway' / name).read_bytes()
        if hashlib.sha256(raw).hexdigest() != pin:
            sys.exit(f'{name}: cursor source does not match pin {pin}')
        sources[name] = raw.decode('utf-8')

    protocol = cursor_include('PROTOCOL')
    gdk_protocol = cursor_include('PROTOCOL', True)
    client = apply(client, [
        ('#include "broadway-toplevel-protocol.h"\n',
         '#include "broadway-toplevel-protocol.h"\n' + gdk_protocol),
    ], 'cursor client') + cursor_include('CLIENT')
    server = apply(server, [
        ('struct BroadwayWindow {\n', protocol + 'struct BroadwayWindow {\n'
         '#ifdef __EMSCRIPTEN__\n  BroadwayRequestCursor *cursor;\n#endif\n'),
        ('      g_free (window->cached_surface_name);\n',
         '#ifdef __EMSCRIPTEN__\n      g_free (window->cursor);\n#endif\n'
         '      g_free (window->cached_surface_name);\n'),
        ('      if (window->transient_for != -1)\n',
         '#ifdef __EMSCRIPTEN__\n'
         '      if (window->cursor)\n'
         '        broadway_output_cursor (server->output, window->cursor);\n'
         '#endif\n      if (window->transient_for != -1)\n'),
        ('static void broadway_server_resync_windows (BroadwayServer *server);\n',
         '#ifdef __EMSCRIPTEN__\n'
         'void broadway_output_cursor (BroadwayOutput *, const BroadwayRequestCursor *);\n'
         '#endif\nstatic void broadway_server_resync_windows (BroadwayServer *server);\n'),
    ], 'cursor server') + cursor_include('SERVER')
    daemon = apply(daemon, [
        ('static void\nclient_handle_request (BroadwayClient *client,',
         protocol + '#ifdef __EMSCRIPTEN__\n'
         'static void cursor_request (BroadwayClient *, const BroadwayRequestCursor *);\n'
         '#endif\nstatic void\nclient_handle_request (BroadwayClient *client,'),
        ('    case BROADWAY_REQUEST_SET_TITLE:\n    case BROADWAY_REQUEST_SET_APP_ID:\n    case BROADWAY_REQUEST_SET_ICON:\n    case BROADWAY_REQUEST_SET_TOPLEVEL_STATE:\n    case BROADWAY_REQUEST_WATCH_TOPLEVELS:',
         '#ifdef __EMSCRIPTEN__\n    case BROADWAY_REQUEST_SET_CURSOR:\n'
         '      cursor_request (client, (const BroadwayRequestCursor *) request);\n'
         '      break;\n#endif\n'
         '    case BROADWAY_REQUEST_SET_TITLE:\n    case BROADWAY_REQUEST_SET_APP_ID:\n    case BROADWAY_REQUEST_SET_ICON:\n    case BROADWAY_REQUEST_SET_TOPLEVEL_STATE:\n    case BROADWAY_REQUEST_WATCH_TOPLEVELS:'),
    ], 'cursor daemon') + cursor_include('DAEMON')
    window_path = out / 'gdkwindow-broadway.c'
    window = apply(window_path.read_text(), [
        ('#include "broadway-toplevel-protocol.h"\n',
         '#include "broadway-toplevel-protocol.h"\n' + gdk_protocol),
        ('static void\ngdk_window_broadway_set_device_cursor (GdkWindow *window,',
         cursor_include('WINDOW') + '\nstatic void\ngdk_window_broadway_set_device_cursor (GdkWindow *window,'),
        ('  if (!GDK_WINDOW_DESTROYED (window))\n    GDK_DEVICE_GET_CLASS (device)->set_window_cursor (device, window, cursor);',
         '  if (!GDK_WINDOW_DESTROYED (window))\n    {\n'
         '#ifdef __EMSCRIPTEN__\n'
         '      if (gdk_device_get_source (device) != GDK_SOURCE_KEYBOARD)\n'
         '        vibeos_window_cursor (window, cursor);\n'
         '#endif\n      GDK_DEVICE_GET_CLASS (device)->set_window_cursor (device, window, cursor);\n    }'),
    ], 'cursor window')
    window_path.write_text(window)

    obj = apply(sources['gdkcursor-broadway.c'], [
        ('  GdkCursor cursor;\n', '  GdkCursor cursor;\n'
         '#ifdef __EMSCRIPTEN__\n  gchar *name;\n  cairo_surface_t *surface;\n'
         '  gdouble xhot, yhot;\n#endif\n'),
        ('  G_OBJECT_CLASS (gdk_broadway_cursor_parent_class)->finalize (object);',
         '#ifdef __EMSCRIPTEN__\n'
         '  GdkBroadwayCursor *self = (GdkBroadwayCursor *) object;\n'
         '  g_free (self->name);\n'
         '  if (self->surface) cairo_surface_destroy (self->surface);\n'
         '#endif\n  G_OBJECT_CLASS (gdk_broadway_cursor_parent_class)->finalize (object);'),
        ('  g_return_val_if_fail (cursor != NULL, NULL);\n\n  return NULL;',
         '  g_return_val_if_fail (cursor != NULL, NULL);\n'
         '#ifdef __EMSCRIPTEN__\n'
         '  GdkBroadwayCursor *self = (GdkBroadwayCursor *) cursor;\n'
         '  if (x_hot) *x_hot = self->xhot;\n'
         '  if (y_hot) *y_hot = self->yhot;\n'
         '  if (self->surface) return cairo_surface_reference (self->surface);\n'
         '#endif\n  return NULL;'),
        ('  cursor = (GdkCursor *) private;\n',
         '#ifdef __EMSCRIPTEN__\n'
         '  private->surface = cairo_surface_reference (surface);\n'
         '  private->xhot = x;\n  private->yhot = y;\n#endif\n'
         '  cursor = (GdkCursor *) private;\n'),
    ], 'cursor object')
    # The named constructor is the final GDK_CURSOR_IS_PIXMAP constructor.
    anchor = '  return GDK_CURSOR (private);\n}\n\ngboolean\n_gdk_broadway_display_supports_cursor_alpha'
    obj = apply(obj, [(anchor, '#ifdef __EMSCRIPTEN__\n'
        '  private->name = g_strdup (name);\n#endif\n' + anchor)], 'named cursor')
    (out / 'gdkcursor-broadway.c').write_text(obj + cursor_include('OBJECT'))

    js = apply(sources['broadway.js'], [
        ('var active = false;\n', (pathlib.Path(__file__).with_name('broadway-cursor.js').read_text()
                                    + '\nvar active = false;\n')),
        ("\tcase 'g': // Grab", """\tcase 'C': // vibeOS surface cursor
            id = cmd.get_16();
            var cursorKind = cmd.get_16(), cursorWidth = cmd.get_16(), cursorHeight = cmd.get_16();
            var cursorX = cmd.get_16(), cursorY = cmd.get_16(), cursorScale = cmd.get_16();
            cmdSetCursor(id, cursorKind, cursorWidth, cursorHeight, cursorX, cursorY,
                         cursorScale, cmd.get_data());
            break;

\tcase 'g': // Grab"""),
    ], 'browser cursor')
    (out / 'broadway.js').write_text(js)
    return client, server, daemon


# broadway-output.c also carries the raw buffer patch in main (), so the
# cursor op is layered on that text rather than on the pinned upstream copy:
# writing both from upstream would let the later write drop the other patch.
def apply_cursor_output(output):
    output = apply(output, [
        ('#include "broadway-output.h"\n', '#include "broadway-output.h"\n'
         '#include "broadway-protocol.h"\n' + cursor_include('PROTOCOL')),
    ], 'cursor output')
    return output + cursor_include('OUTPUT')


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1])
    out = pathlib.Path(sys.argv[2])
    sources = {}
    for rel, pin in PINS.items():
        data = (root / rel).read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        if digest != pin:
            sys.exit(f'{rel}: SHA-256 {digest} does not match pin {pin}')
        sources[rel] = data.decode('utf-8')

    client = apply(sources['gdk/broadway/gdkbroadway-server.c'], CLIENT, 'gdkbroadway-server.c')
    server = apply(sources['gdk/broadway/broadway-server.c'], SERVER, 'broadway-server.c') + SERVER_APPEND
    daemon = apply(sources['gdk/broadway/broadwayd.c'], DAEMON, 'broadwayd.c') + DAEMON_APPEND
    client, server, daemon = apply_toplevels(root, out, client, server, daemon)

    out.mkdir(parents=True, exist_ok=True)
    client, server, daemon = apply_cursor(root, out, client, server, daemon)
    (out / 'gdkbroadway-server.c').write_text(client)
    (out / 'broadway-server.c').write_text(server)
    (out / 'broadwayd.c').write_text(daemon)
    dnd = sources['gdk/broadway/gdkdnd-broadway.c']
    anchor = '#define GDK_TYPE_BROADWAY_DRAG_CONTEXT'
    if dnd.count(anchor) != 1:
        sys.exit('gdkdnd-broadway.c: missing drag context anchor')
    original = dnd.index(anchor)
    (out / 'gdkdnd-broadway.c').write_text(
        dnd[:original] + '#ifdef __EMSCRIPTEN__\n'
        + pathlib.Path(__file__).with_name('gdkdnd-local.inc.c').read_text()
        + '#else\n' + dnd[original:] + '#endif\n')
    # GtkTreeView passes the gesture's borrowed event. Taking a GTK grab
    # and resetting the widget's controllers can free it before the initial
    # motion callback, so keep a copy for the whole drag-begin call.
    gtk_dnd = apply(sources['gtk/gtkdnd.c'], [
        ('  gboolean managed;\n\n  managed = gtk_drag_is_managed (widget);',
         '  gboolean managed;\n'
         '#ifdef __EMSCRIPTEN__\n'
         '  g_autoptr (GdkEvent) saved_event = event ? gdk_event_copy (event) : NULL;\n'
         '  event = saved_event;\n'
         '#endif\n\n'
         '  managed = gtk_drag_is_managed (widget);'),
    ], 'gtkdnd.c (drag event lifetime)')
    (out / 'gtkdnd.c').write_text(gtk_dnd)
    apply_selection(root, out)
    output = apply(sources['gdk/broadway/broadway-output.c'], [
        ('void\nbroadway_output_put_buffer (',
         '#ifdef __EMSCRIPTEN__\n'
         '#include <emscripten/emscripten.h>\n'
         'static gboolean vibeos_raw_buffers = FALSE;\n'
         'EMSCRIPTEN_KEEPALIVE void broadway_wasm_raw_buffers (int enabled)\n'
         '{ vibeos_raw_buffers = enabled != 0; }\n'
         '#endif\n\n'
         'void\nbroadway_output_put_buffer ('),
        ('  write_header (output, BROADWAY_OP_PUT_BUFFER);',
         '#ifdef __EMSCRIPTEN__\n'
         '  write_header (output, vibeos_raw_buffers ? \'B\' : BROADWAY_OP_PUT_BUFFER);\n'
         '#else\n'
         '  write_header (output, BROADWAY_OP_PUT_BUFFER);\n'
         '#endif'),
        ('  compressor = g_zlib_compressor_new (G_ZLIB_COMPRESSOR_FORMAT_RAW, -1);',
         '#ifdef __EMSCRIPTEN__\n'
         '  if (vibeos_raw_buffers)\n'
         '    {\n'
         '      append_uint32 (output, encoded->len);\n'
         '      g_string_append_len (output->buf, encoded->str, encoded->len);\n'
         '      g_string_free (encoded, TRUE);\n'
         '      return;\n'
         '    }\n'
         '#endif\n'
         '  compressor = g_zlib_compressor_new (G_ZLIB_COMPRESSOR_FORMAT_RAW, -1);'),
    ], 'broadway-output.c')
    (out / 'broadway-output.c').write_text(apply_cursor_output(output))
    print(f'PASS patched upstream Broadway client, server, daemon, drag and selection into {out}')


if __name__ == '__main__':
    main()
