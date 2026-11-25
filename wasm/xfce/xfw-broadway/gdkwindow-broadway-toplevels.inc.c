
/* vibeOS toplevel registry, GDK window side: appended to upstream
 * gdk/broadway/gdkwindow-broadway.c by wasm/xfce/broadway-wasm/
 * patch-broadway-wasm.py. The edits in that script make set_title,
 * set_icon_list, set_type_hint, the skip and urgency hints, show, hide,
 * iconify, maximize and fullscreen publish the toplevel to broadwayd, and
 * implement iconify and fullscreen, which are empty in upstream Broadway.
 * See broadway-toplevel-protocol.h. */

#include <unistd.h>

#define BROADWAY_TOPLEVEL_TYPE_HINT_KEY "vibeos-broadway-type-hint"
#define BROADWAY_TOPLEVEL_FLAGS_KEY "vibeos-broadway-flags"
#define BROADWAY_TOPLEVEL_PRE_FULLSCREEN_KEY "vibeos-broadway-pre-fullscreen"

static GdkBroadwayServer *
broadway_toplevel_server (GdkWindow *window)
{
  return GDK_BROADWAY_DISPLAY (gdk_window_get_display (window))->server;
}

static gboolean
broadway_toplevel_is_published (GdkWindow *window)
{
  return !GDK_WINDOW_DESTROYED (window)
    && GDK_WINDOW_TYPE (window) == GDK_WINDOW_TOPLEVEL;
}

static guint32
broadway_toplevel_flags (GdkWindow *window)
{
  return GPOINTER_TO_UINT (g_object_get_data (G_OBJECT (window), BROADWAY_TOPLEVEL_FLAGS_KEY));
}

static void
broadway_toplevel_publish_state (GdkWindow *window)
{
  GdkWindowImplBroadway *impl;
  guint32 state = 0;

  if (!broadway_toplevel_is_published (window))
    return;

  impl = GDK_WINDOW_IMPL_BROADWAY (window->impl);
  if (impl->visible)
    state |= BROADWAY_TOPLEVEL_STATE_MAPPED;
  if (window->state & GDK_WINDOW_STATE_ICONIFIED)
    state |= BROADWAY_TOPLEVEL_STATE_MINIMIZED;
  if (window->state & GDK_WINDOW_STATE_MAXIMIZED)
    state |= BROADWAY_TOPLEVEL_STATE_MAXIMIZED;
  if (window->state & GDK_WINDOW_STATE_FULLSCREEN)
    state |= BROADWAY_TOPLEVEL_STATE_FULLSCREEN;
  state |= broadway_toplevel_flags (window);

  _gdk_broadway_server_window_set_toplevel_state (broadway_toplevel_server (window), impl->id, state,
                                                  GPOINTER_TO_UINT (g_object_get_data (G_OBJECT (window),
                                                                                       BROADWAY_TOPLEVEL_TYPE_HINT_KEY)));
}

static void
broadway_toplevel_set_flag (GdkWindow *window,
                            guint32    flag,
                            gboolean   setting)
{
  guint32 flags = broadway_toplevel_flags (window);

  if (setting)
    flags |= flag;
  else
    flags &= ~flag;
  if (flags == broadway_toplevel_flags (window))
    return;
  g_object_set_data (G_OBJECT (window), BROADWAY_TOPLEVEL_FLAGS_KEY, GUINT_TO_POINTER (flags));
  broadway_toplevel_publish_state (window);
}

static void
broadway_toplevel_publish_identity (GdkWindow *window)
{
  const char *prgname = g_get_prgname ();
  const char *class_name = gdk_get_program_class ();

  if (!broadway_toplevel_is_published (window))
    return;

  _gdk_broadway_server_window_set_app_id (broadway_toplevel_server (window),
                                          GDK_WINDOW_IMPL_BROADWAY (window->impl)->id,
                                          prgname != NULL ? prgname : class_name,
                                          class_name,
                                          (guint32) getpid ());
}

static void
broadway_toplevel_publish_title (GdkWindow   *window,
                                 const gchar *title)
{
  if (!broadway_toplevel_is_published (window))
    return;

  _gdk_broadway_server_window_set_title (broadway_toplevel_server (window),
                                         GDK_WINDOW_IMPL_BROADWAY (window->impl)->id,
                                         title);
}

/* Picks the largest icon that fits BROADWAY_TOPLEVEL_ICON_MAX, or scales
 * the smallest one down, and sends it as non-premultiplied RGBA. */
static void
broadway_toplevel_publish_icon (GdkWindow *window,
                                GList     *pixbufs)
{
  GdkPixbuf *best = NULL;
  GdkPixbuf *rgba = NULL;
  guint8 *data = NULL;
  int width = 0, height = 0;
  GList *l;

  if (!broadway_toplevel_is_published (window))
    return;

  for (l = pixbufs; l != NULL; l = l->next)
    {
      GdkPixbuf *candidate = l->data;
      int size = MAX (gdk_pixbuf_get_width (candidate), gdk_pixbuf_get_height (candidate));
      int best_size = best != NULL ? MAX (gdk_pixbuf_get_width (best), gdk_pixbuf_get_height (best)) : 0;

      if (best == NULL
          || (size <= BROADWAY_TOPLEVEL_ICON_MAX && (best_size > BROADWAY_TOPLEVEL_ICON_MAX || size > best_size))
          || (size > BROADWAY_TOPLEVEL_ICON_MAX && best_size > BROADWAY_TOPLEVEL_ICON_MAX && size < best_size))
        best = candidate;
    }

  if (best != NULL)
    {
      int source_width = gdk_pixbuf_get_width (best);
      int source_height = gdk_pixbuf_get_height (best);
      int y;

      width = source_width;
      height = source_height;
      if (MAX (width, height) > BROADWAY_TOPLEVEL_ICON_MAX)
        {
          if (width >= height)
            {
              height = MAX (1, height * BROADWAY_TOPLEVEL_ICON_MAX / width);
              width = BROADWAY_TOPLEVEL_ICON_MAX;
            }
          else
            {
              width = MAX (1, width * BROADWAY_TOPLEVEL_ICON_MAX / height);
              height = BROADWAY_TOPLEVEL_ICON_MAX;
            }
          rgba = gdk_pixbuf_scale_simple (best, width, height, GDK_INTERP_BILINEAR);
        }
      else
        rgba = g_object_ref (best);

      if (!gdk_pixbuf_get_has_alpha (rgba) || gdk_pixbuf_get_n_channels (rgba) != 4)
        {
          GdkPixbuf *with_alpha = gdk_pixbuf_add_alpha (rgba, FALSE, 0, 0, 0);
          g_object_unref (rgba);
          rgba = with_alpha;
        }

      data = g_malloc ((gsize) width * height * 4);
      for (y = 0; y < height; y++)
        memcpy (data + (gsize) y * width * 4,
                gdk_pixbuf_read_pixels (rgba) + (gsize) y * gdk_pixbuf_get_rowstride (rgba),
                (gsize) width * 4);
      g_object_unref (rgba);
    }

  _gdk_broadway_server_window_set_icon (broadway_toplevel_server (window),
                                        GDK_WINDOW_IMPL_BROADWAY (window->impl)->id,
                                        width, height, data);
  g_free (data);
}

static void
broadway_toplevel_iconify (GdkWindow *window)
{
  GdkWindowImplBroadway *impl = GDK_WINDOW_IMPL_BROADWAY (window->impl);

  if (window->state & GDK_WINDOW_STATE_ICONIFIED)
    return;

  gdk_synthesize_window_state (window, 0, GDK_WINDOW_STATE_ICONIFIED);
  broadway_toplevel_publish_state (window);
  /* the surface leaves the browser page; GDK keeps the window mapped, as
   * an iconified X11 window stays a managed client of its WM */
  if (impl->visible
      && _gdk_broadway_server_window_hide (broadway_toplevel_server (window), impl->id))
    queue_flush (window);
}

static void
broadway_toplevel_deiconify (GdkWindow *window)
{
  GdkWindowImplBroadway *impl = GDK_WINDOW_IMPL_BROADWAY (window->impl);

  if (!(window->state & GDK_WINDOW_STATE_ICONIFIED))
    return;

  gdk_synthesize_window_state (window, GDK_WINDOW_STATE_ICONIFIED, 0);
  broadway_toplevel_publish_state (window);
  if (impl->visible
      && _gdk_broadway_server_window_show (broadway_toplevel_server (window), impl->id))
    queue_flush (window);
}

static void
broadway_toplevel_fullscreen (GdkWindow *window)
{
  GdkRectangle *saved;
  GdkScreen *screen;

  if (window->state & GDK_WINDOW_STATE_FULLSCREEN)
    return;

  saved = g_new (GdkRectangle, 1);
  saved->x = window->x;
  saved->y = window->y;
  saved->width = window->width;
  saved->height = window->height;
  g_object_set_data_full (G_OBJECT (window), BROADWAY_TOPLEVEL_PRE_FULLSCREEN_KEY, saved, g_free);

  gdk_synthesize_window_state (window, 0, GDK_WINDOW_STATE_FULLSCREEN);
  broadway_toplevel_publish_state (window);

  screen = gdk_window_get_screen (window);
  gdk_window_move_resize (window, 0, 0,
                          gdk_screen_get_width (screen),
                          gdk_screen_get_height (screen));
}

static void
broadway_toplevel_unfullscreen (GdkWindow *window)
{
  GdkRectangle *saved;

  if (!(window->state & GDK_WINDOW_STATE_FULLSCREEN))
    return;

  gdk_synthesize_window_state (window, GDK_WINDOW_STATE_FULLSCREEN, 0);
  broadway_toplevel_publish_state (window);

  saved = g_object_get_data (G_OBJECT (window), BROADWAY_TOPLEVEL_PRE_FULLSCREEN_KEY);
  if (saved != NULL)
    gdk_window_move_resize (window, saved->x, saved->y, saved->width, saved->height);
  g_object_set_data (G_OBJECT (window), BROADWAY_TOPLEVEL_PRE_FULLSCREEN_KEY, NULL);
}

/* A manager asked broadwayd to change one of our toplevels. */
void
_gdk_broadway_window_handle_wm_request (GdkWindow                    *window,
                                        const BroadwayInputWmRequest *request)
{
  if (!broadway_toplevel_is_published (window))
    return;

  switch (request->action)
    {
    case BROADWAY_TOPLEVEL_ACTION_MINIMIZE:
      gdk_window_iconify (window);
      break;
    case BROADWAY_TOPLEVEL_ACTION_UNMINIMIZE:
      gdk_window_deiconify (window);
      break;
    case BROADWAY_TOPLEVEL_ACTION_MAXIMIZE:
      gdk_window_maximize (window);
      break;
    case BROADWAY_TOPLEVEL_ACTION_UNMAXIMIZE:
      gdk_window_unmaximize (window);
      break;
    case BROADWAY_TOPLEVEL_ACTION_FULLSCREEN:
      gdk_window_fullscreen (window);
      break;
    case BROADWAY_TOPLEVEL_ACTION_UNFULLSCREEN:
      gdk_window_unfullscreen (window);
      break;
    case BROADWAY_TOPLEVEL_ACTION_MOVE_RESIZE:
      gdk_window_move_resize (window, request->x, request->y,
                              MAX (1, request->width), MAX (1, request->height));
      break;
    case BROADWAY_TOPLEVEL_ACTION_SET_SKIP_TASKBAR:
      gdk_window_set_skip_taskbar_hint (window, request->x != 0);
      break;
    case BROADWAY_TOPLEVEL_ACTION_SET_SKIP_PAGER:
      gdk_window_set_skip_pager_hint (window, request->x != 0);
      break;
    default:
      g_warning ("Unknown Broadway window manager request %u", request->action);
      break;
    }
}

/* Screen scale (BROADWAY_EVENT_SCREEN_SCALE in broadway-toplevel-protocol.h).
 * Upstream Broadway has no scale factor, so at a browser devicePixelRatio of
 * 2 every surface was drawn at logical size and the browser stretched it.
 * One scale holds for the whole display, as broadwayd has one screen. */
static gint broadway_window_scale = 1;

static gint
broadway_window_get_scale_factor (GdkWindow *window)
{
  return broadway_window_scale;
}

static cairo_surface_t *
broadway_window_create_surface (GdkWindow *window)
{
  cairo_surface_t *surface;

  surface = _gdk_broadway_server_create_surface (gdk_window_get_width (window) * broadway_window_scale,
                                                 gdk_window_get_height (window) * broadway_window_scale);
  cairo_surface_set_device_scale (surface, broadway_window_scale, broadway_window_scale);
  return surface;
}

/* As _gdk_x11_window_set_window_scale () does on X11: new surfaces at the
 * new scale, then a configure event, on which GtkWindow's
 * check_scale_changed () reloads icons and styles and queues a redraw. */
void
_gdk_broadway_display_set_scale (GdkDisplay *display,
                                 guint32     scale)
{
  GdkBroadwayDisplay *broadway_display = GDK_BROADWAY_DISPLAY (display);
  GList *l;

  scale = CLAMP (scale, 1, BROADWAY_SCREEN_SCALE_MAX);
  if ((gint) scale == broadway_window_scale)
    return;
  broadway_window_scale = scale;
  if (broadway_display->monitor != NULL)
    gdk_monitor_set_scale_factor (broadway_display->monitor, scale);

  for (l = broadway_display->toplevels; l != NULL; l = l->next)
    {
      GdkWindowImplBroadway *impl = l->data;
      GdkWindow *window = impl->wrapper;
      GdkEvent *event;

      if (window == NULL || GDK_WINDOW_DESTROYED (window))
        continue;
      _gdk_broadway_window_resize_surface (window);
      _gdk_window_update_size (window);

      event = gdk_event_new (GDK_CONFIGURE);
      event->configure.window = g_object_ref (window);
      event->configure.x = window->x;
      event->configure.y = window->y;
      event->configure.width = window->width;
      event->configure.height = window->height;
      gdk_event_put (event);
      gdk_event_free (event);
    }
}
