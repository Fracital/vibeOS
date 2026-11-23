
/* vibeOS toplevel registry, GDK client side: appended to upstream
 * gdk/broadway/gdkbroadway-server.c by wasm/xfce/broadway-wasm/
 * patch-broadway-wasm.py. Publishes a toplevel's title, application id,
 * icon and state to broadwayd. See broadway-toplevel-protocol.h. */

static gsize
broadway_toplevel_utf8_bytes (const char *text)
{
  const char *end;

  if (text == NULL)
    return 0;
  if (strlen (text) <= BROADWAY_TOPLEVEL_TEXT_MAX)
    return strlen (text);
  /* cut at a character boundary */
  end = g_utf8_find_prev_char (text, text + BROADWAY_TOPLEVEL_TEXT_MAX + 1);
  return end != NULL ? (gsize) (end - text) : 0;
}

void
_gdk_broadway_server_window_set_title (GdkBroadwayServer *server,
                                       gint               id,
                                       const char        *title)
{
  BroadwayRequestSetTitle *msg;
  gsize length = broadway_toplevel_utf8_bytes (title);
  gsize size = BROADWAY_TOPLEVEL_PAD4 (G_STRUCT_OFFSET (BroadwayRequestSetTitle, data) + length + 1);

  msg = g_malloc0 (size);
  msg->id = id;
  msg->length = length;
  if (length > 0)
    memcpy (msg->data, title, length);
  gdk_broadway_server_send_message_with_size (server, &msg->base, size,
                                              BROADWAY_REQUEST_SET_TITLE);
  g_free (msg);
}

void
_gdk_broadway_server_window_set_app_id (GdkBroadwayServer *server,
                                        gint               id,
                                        const char        *app_id,
                                        const char        *class_name,
                                        guint32            pid)
{
  BroadwayRequestSetAppId *msg;
  gsize app_id_length = broadway_toplevel_utf8_bytes (app_id);
  gsize class_length = broadway_toplevel_utf8_bytes (class_name);
  gsize size = BROADWAY_TOPLEVEL_PAD4 (G_STRUCT_OFFSET (BroadwayRequestSetAppId, data)
                                       + app_id_length + 1 + class_length + 1);

  msg = g_malloc0 (size);
  msg->id = id;
  msg->pid = pid;
  msg->app_id_length = app_id_length;
  msg->class_length = class_length;
  if (app_id_length > 0)
    memcpy (msg->data, app_id, app_id_length);
  if (class_length > 0)
    memcpy (msg->data + app_id_length + 1, class_name, class_length);
  gdk_broadway_server_send_message_with_size (server, &msg->base, size,
                                              BROADWAY_REQUEST_SET_APP_ID);
  g_free (msg);
}

void
_gdk_broadway_server_window_set_icon (GdkBroadwayServer *server,
                                      gint               id,
                                      guint32            width,
                                      guint32            height,
                                      const guint8      *rgba)
{
  BroadwayRequestSetIcon *msg;
  gsize bytes;
  gsize size;

  if (rgba == NULL || width == 0 || height == 0
      || width > BROADWAY_TOPLEVEL_ICON_MAX || height > BROADWAY_TOPLEVEL_ICON_MAX)
    width = height = 0;
  bytes = (gsize) width * height * 4;
  size = BROADWAY_TOPLEVEL_PAD4 (G_STRUCT_OFFSET (BroadwayRequestSetIcon, data) + bytes);

  msg = g_malloc0 (size);
  msg->id = id;
  msg->width = width;
  msg->height = height;
  if (bytes > 0)
    memcpy (msg->data, rgba, bytes);
  gdk_broadway_server_send_message_with_size (server, &msg->base, size,
                                              BROADWAY_REQUEST_SET_ICON);
  g_free (msg);
}

void
_gdk_broadway_server_window_set_toplevel_state (GdkBroadwayServer *server,
                                                gint               id,
                                                guint32            state,
                                                guint32            type_hint)
{
  BroadwayRequestSetToplevelState msg;

  msg.id = id;
  msg.state = state & BROADWAY_TOPLEVEL_CLIENT_STATE_MASK;
  msg.type_hint = type_hint;
  gdk_broadway_server_send_message (server, msg,
                                    BROADWAY_REQUEST_SET_TOPLEVEL_STATE);
}
