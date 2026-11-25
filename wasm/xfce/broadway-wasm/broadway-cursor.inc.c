/* vibeOS Broadway cursor extension, LGPL-2.1-or-later.
 * The request is padded to four bytes; the browser op is packed.
 * Images are straight RGBA, in device pixels, not CSS pixels. */
#if defined(VIBEOS_CURSOR_PROTOCOL)
#define BROADWAY_REQUEST_SET_CURSOR 0x7610
#define BROADWAY_CURSOR_MAX 128
typedef struct {
  BroadwayRequestBase base;
  guint32 id, kind, width, height, xhot, yhot, scale, length;
  guint8 data[];
} BroadwayRequestCursor;
#if defined(VIBEOS_CURSOR_GDK)
void vibeos_cursor_send (GdkBroadwayServer *, gint, guint32, guint32, guint32,
                         guint32, guint32, guint32, const guint8 *, gsize);
#endif
#elif defined(VIBEOS_CURSOR_CLIENT)
void
vibeos_cursor_send (GdkBroadwayServer *server, gint id, guint32 kind,
                    guint32 width, guint32 height, guint32 xhot, guint32 yhot,
                    guint32 scale, const guint8 *data, gsize length)
{
  gsize size = (sizeof (BroadwayRequestCursor) + length + 3) & ~(gsize) 3;
  BroadwayRequestCursor *msg = g_malloc0 (size);
  msg->id = id;
  msg->kind = kind;
  msg->width = width;
  msg->height = height;
  msg->xhot = xhot;
  msg->yhot = yhot;
  msg->scale = scale;
  msg->length = length;
  memcpy (msg->data, data, length);
  gdk_broadway_server_send_message_with_size (server, &msg->base, size,
                                              BROADWAY_REQUEST_SET_CURSOR);
  g_free (msg);
}
#elif defined(VIBEOS_CURSOR_WINDOW)
const gchar *vibeos_cursor_name (GdkCursor *);
static void
vibeos_window_cursor (GdkWindow *window, GdkCursor *cursor)
{
  GdkWindowImplBroadway *impl = GDK_WINDOW_IMPL_BROADWAY (window->impl);
  GdkBroadwayDisplay *display = GDK_BROADWAY_DISPLAY (gdk_window_get_display (window));
  const gchar *name = cursor ? vibeos_cursor_name (cursor) : "default";
  if (name)
    vibeos_cursor_send (display->server, impl->id, 0, 0, 0, 0, 0, 1,
                         (const guint8 *) name, MIN (strlen (name), 64));
  else
    {
      gdouble x = 0, y = 0, sx = 1, sy = 1;
      cairo_surface_t *surface = gdk_cursor_get_surface (cursor, &x, &y);
      if (surface && cairo_surface_get_type (surface) == CAIRO_SURFACE_TYPE_IMAGE)
        {
          gint w = cairo_image_surface_get_width (surface);
          gint h = cairo_image_surface_get_height (surface);
          cairo_surface_get_device_scale (surface, &sx, &sy);
          if (w > 0 && h > 0 && w <= BROADWAY_CURSOR_MAX && h <= BROADWAY_CURSOR_MAX)
            {
              GdkPixbuf *pixbuf = gdk_pixbuf_get_from_surface (surface, 0, 0,
                                                              w, h);
              if (pixbuf)
                {
                  guint8 pixels[BROADWAY_CURSOR_MAX * BROADWAY_CURSOR_MAX * 4];
                  gint pw = gdk_pixbuf_get_width (pixbuf);
                  gint ph = gdk_pixbuf_get_height (pixbuf);
                  gint stride = gdk_pixbuf_get_rowstride (pixbuf);
                  gint channels = gdk_pixbuf_get_n_channels (pixbuf);
                  const guint8 *src = gdk_pixbuf_read_pixels (pixbuf);
                  if (pw == w && ph == h)
                    {
                      for (gint row = 0; row < h; row++)
                        for (gint col = 0; col < w; col++)
                          {
                            const guint8 *p = src + row * stride + col * channels;
                            guint8 *q = pixels + (row * w + col) * 4;
                            q[0] = p[0]; q[1] = p[1]; q[2] = p[2];
                            q[3] = channels == 4 ? p[3] : 255;
                          }
                      vibeos_cursor_send (display->server, impl->id, 1, w, h,
                                           CLAMP ((gint) (x * sx), 0, w - 1),
                                           CLAMP ((gint) (y * sy), 0, h - 1),
                                           CLAMP ((guint32) sx, 1, 4), pixels, w * h * 4);
                    }
                  g_object_unref (pixbuf);
                }
            }
        }
      if (surface) cairo_surface_destroy (surface);
    }
  queue_flush (window);
}
#elif defined(VIBEOS_CURSOR_OBJECT)
const gchar *
vibeos_cursor_name (GdkCursor *cursor)
{
  GdkBroadwayCursor *self = (GdkBroadwayCursor *) cursor;
  if (self->name) return self->name;
  if (self->surface) return NULL;
  switch (gdk_cursor_get_cursor_type (cursor))
    {
    case GDK_BLANK_CURSOR: return "none";
    case GDK_XTERM: return "text";
    case GDK_HAND1: case GDK_HAND2: return "pointer";
    case GDK_CROSS: case GDK_CROSSHAIR: case GDK_TCROSS: return "crosshair";
    case GDK_WATCH: case GDK_CLOCK: return "wait";
    case GDK_FLEUR: return "move";
    case GDK_TOP_SIDE: case GDK_SB_UP_ARROW: return "n-resize";
    case GDK_BOTTOM_SIDE: case GDK_SB_DOWN_ARROW: return "s-resize";
    case GDK_LEFT_SIDE: case GDK_SB_LEFT_ARROW: return "w-resize";
    case GDK_RIGHT_SIDE: case GDK_SB_RIGHT_ARROW: return "e-resize";
    case GDK_TOP_LEFT_CORNER: return "nw-resize";
    case GDK_TOP_RIGHT_CORNER: return "ne-resize";
    case GDK_BOTTOM_LEFT_CORNER: return "sw-resize";
    case GDK_BOTTOM_RIGHT_CORNER: return "se-resize";
    case GDK_SB_H_DOUBLE_ARROW: case GDK_DOUBLE_ARROW: return "ew-resize";
    case GDK_SB_V_DOUBLE_ARROW: return "ns-resize";
    case GDK_QUESTION_ARROW: return "help";
    case GDK_PENCIL: return "crosshair";
    default: return "default";
    }
}
#elif defined(VIBEOS_CURSOR_OUTPUT)
void
broadway_output_cursor (BroadwayOutput *output, const BroadwayRequestCursor *msg)
{
  write_header (output, 'C');
  append_uint16 (output, msg->id);
  append_uint16 (output, msg->kind);
  append_uint16 (output, msg->width);
  append_uint16 (output, msg->height);
  append_uint16 (output, msg->xhot);
  append_uint16 (output, msg->yhot);
  append_uint16 (output, msg->scale);
  append_uint32 (output, msg->length);
  g_string_append_len (output->buf, (const gchar *) msg->data, msg->length);
}
#elif defined(VIBEOS_CURSOR_SERVER)
void broadway_output_cursor (BroadwayOutput *, const BroadwayRequestCursor *);
void
broadway_server_cursor (BroadwayServer *server, const BroadwayRequestCursor *msg)
{
  BroadwayWindow *window = g_hash_table_lookup (server->id_ht, GINT_TO_POINTER (msg->id));
  if (!window) return;
  g_free (window->cursor);
  window->cursor = g_memdup (msg, sizeof (*msg) + msg->length);
  if (server->output)
    broadway_output_cursor (server->output, msg);
}
#elif defined(VIBEOS_CURSOR_DAEMON)
void broadway_server_cursor (BroadwayServer *, const BroadwayRequestCursor *);
static void
cursor_request (BroadwayClient *client, const BroadwayRequestCursor *msg)
{
  if (msg->base.size < sizeof (*msg) ||
      msg->length > msg->base.size - sizeof (*msg) ||
      msg->id > 65535 || !g_list_find (client->windows, GUINT_TO_POINTER (msg->id)))
    return;
  if (msg->kind == 0)
    {
      if (!msg->length || msg->length > 64 || !g_utf8_validate ((const gchar *) msg->data, msg->length, NULL))
        return;
    }
  else if (msg->kind == 1)
    {
      if (!msg->width || !msg->height || msg->width > BROADWAY_CURSOR_MAX ||
          msg->height > BROADWAY_CURSOR_MAX || msg->xhot >= msg->width ||
          msg->yhot >= msg->height || !msg->scale || msg->scale > 4 ||
          msg->length != msg->width * msg->height * 4)
        return;
    }
  else return;
  broadway_server_cursor (server, msg);
}
#endif
