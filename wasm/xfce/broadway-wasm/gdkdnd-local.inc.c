/* Same-process GDK drag and drop for GTK 3.24.53 Broadway on wasm32.
 * GTK's local selection path already transfers the offered data, including
 * DELETE for moves. The backend only needs to deliver the GDK drag events.
 * See gdk/win32/gdkdnd-win32.c's local protocol and gtk/gtkdnd.c upstream.
 * This code is inserted into the LGPL upstream gdkdnd-broadway.c. */

#define GDK_TYPE_BROADWAY_DRAG_CONTEXT (gdk_broadway_drag_context_get_type ())
#define GDK_BROADWAY_DRAG_CONTEXT(object) ((GdkBroadwayDragContext *) (object))

typedef struct _GdkBroadwayDragContext GdkBroadwayDragContext;
typedef struct _GdkBroadwayDragContextClass GdkBroadwayDragContextClass;

struct _GdkBroadwayDragContext
{
  GdkDragContext context;
  GdkDragContext *destination;
  GWeakRef source;
  gint x_root, y_root;
  gboolean waiting;
  gboolean dropped;
  gboolean success;
};

struct _GdkBroadwayDragContextClass
{
  GdkDragContextClass parent_class;
};

GType gdk_broadway_drag_context_get_type (void);
G_DEFINE_TYPE (GdkBroadwayDragContext, gdk_broadway_drag_context, GDK_TYPE_DRAG_CONTEXT)

static void
gdk_broadway_drag_context_init (GdkBroadwayDragContext *local)
{
  g_weak_ref_init (&local->source, NULL);
}

static void
gdk_broadway_drag_context_finalize (GObject *object)
{
  GdkBroadwayDragContext *local = GDK_BROADWAY_DRAG_CONTEXT (object);

  g_clear_object (&local->destination);
  g_weak_ref_clear (&local->source);
  g_clear_object (&local->context.device);
  G_OBJECT_CLASS (gdk_broadway_drag_context_parent_class)->finalize (object);
}

static void
local_event (GdkDragContext *context,
             GdkWindow      *window,
             GdkEventType    type,
             gint            x_root,
             gint            y_root,
             guint32         time)
{
  GdkEvent *event;
  GdkDevice *device = gdk_drag_context_get_device (context);

  if (!window || gdk_window_is_destroyed (window))
    return;

  event = gdk_event_new (type);
  event->dnd.window = g_object_ref (window);
  event->dnd.context = g_object_ref (context);
  event->dnd.time = time;
  event->dnd.x_root = x_root;
  event->dnd.y_root = y_root;
  gdk_event_set_screen (event, gdk_window_get_screen (window));
  if (device)
    {
      gdk_event_set_device (event, device);
      gdk_event_set_seat (event, gdk_device_get_seat (device));
    }
  gdk_event_put (event);
  gdk_event_free (event);
}

GdkDragContext *
_gdk_broadway_window_drag_begin (GdkWindow *window,
                                 GdkDevice *device,
                                 GList     *targets,
                                 gint       x_root,
                                 gint       y_root)
{
  GdkDragContext *context;

  g_return_val_if_fail (GDK_WINDOW_IS_BROADWAY (window), NULL);
  context = g_object_new (GDK_TYPE_BROADWAY_DRAG_CONTEXT, NULL);
  context->display = gdk_window_get_display (window);
  context->is_source = TRUE;
  context->source_window = g_object_ref (window);
  context->targets = g_list_copy (targets);
  context->protocol = GDK_DRAG_PROTO_LOCAL;
  gdk_drag_context_set_device (context, device);
  GDK_BROADWAY_DRAG_CONTEXT (context)->x_root = x_root;
  GDK_BROADWAY_DRAG_CONTEXT (context)->y_root = y_root;
  return context;
}

void
_gdk_broadway_window_register_dnd (GdkWindow *window)
{
  g_object_set_data (G_OBJECT (gdk_window_get_toplevel (window)),
                     "vibeos-local-dnd", GINT_TO_POINTER (1));
}

GdkDragProtocol
_gdk_broadway_window_get_drag_protocol (GdkWindow  *window,
                                        GdkWindow **target)
{
  GdkWindow *top = gdk_window_get_toplevel (window);
  gboolean registered = !gdk_window_is_destroyed (top) &&
    g_object_get_data (G_OBJECT (top), "vibeos-local-dnd") != NULL;

  if (target)
    *target = registered ? g_object_ref (top) : NULL;
  return registered ? GDK_DRAG_PROTO_LOCAL : GDK_DRAG_PROTO_NONE;
}

static GdkWindow *
gdk_broadway_drag_context_find_window (GdkDragContext  *context,
                                       GdkWindow       *drag_window,
                                       GdkScreen       *screen,
                                       gint             x_root,
                                       gint             y_root,
                                       GdkDragProtocol *protocol)
{
  GdkWindow *target = NULL;
  GdkWindow *root = gdk_screen_get_root_window (screen);
  GdkBroadwayDisplay *display = GDK_BROADWAY_DISPLAY (context->display);
  GdkWindow *under;
  guint32 id, mask;
  gint32 root_x, root_y;

  *protocol = GDK_DRAG_PROTO_NONE;
  /* Query the actual Broadway surface directly. The upstream device
   * window_at_position returns root-relative coordinates for that surface;
   * the public GDK helper then incorrectly treats them as window-relative
   * and returns NULL for many non-origin windows. */
  _gdk_broadway_server_query_mouse (display->server, &id, &root_x, &root_y, &mask);
  under = g_hash_table_lookup (display->id_ht, GUINT_TO_POINTER (id));
  if (under)
    under = gdk_window_get_toplevel (under);

  /* Broadway's query reports the real surface under the pointer even
   * while the IPC window has a grab. A different client is not a local
   * GdkWindow. The GTK drag icon itself may obscure the destination,
   * since Broadway does not implement input shapes. In that case find
   * the topmost visible local window other than the icon. */
  if (under == drag_window && drag_window != NULL)
    {
      GList *l;
      under = NULL;
      for (l = gdk_window_peek_children (root); l; l = l->next)
        {
          GdkWindow *candidate = l->data;
          gint x, y;

          if (candidate == drag_window || candidate == context->source_window ||
              !gdk_window_is_viewable (candidate))
            continue;
          gdk_window_get_origin (candidate, &x, &y);
          if (x_root >= x && y_root >= y &&
              x_root < x + gdk_window_get_width (candidate) &&
              y_root < y + gdk_window_get_height (candidate))
            {
              under = candidate;
              break;
            }
        }
    }

  if (under && under != root && under != context->source_window)
    *protocol = _gdk_broadway_window_get_drag_protocol (under, &target);
  return target;
}

static void
local_leave (GdkDragContext *context, guint32 time)
{
  GdkBroadwayDragContext *local = GDK_BROADWAY_DRAG_CONTEXT (context);

  if (local->destination)
    {
      local_event (local->destination, context->dest_window, GDK_DRAG_LEAVE,
                   local->x_root, local->y_root, time);
      g_clear_object (&local->destination);
    }
  g_clear_object (&context->dest_window);
  local->waiting = FALSE;
  context->action = 0;
}

static gboolean
gdk_broadway_drag_context_drag_motion (GdkDragContext *context,
                                       GdkWindow      *dest_window,
                                       GdkDragProtocol protocol,
                                       gint            x_root,
                                       gint            y_root,
                                       GdkDragAction   suggested_action,
                                       GdkDragAction   possible_actions,
                                       guint32         time)
{
  GdkBroadwayDragContext *local = GDK_BROADWAY_DRAG_CONTEXT (context);
  GdkDragContext *dest;

  if (local->dropped)
    return FALSE;
  if (protocol != GDK_DRAG_PROTO_LOCAL)
    dest_window = NULL;

  if (context->dest_window != dest_window)
    {
      local_leave (context, time);
      if (dest_window)
        {
          context->dest_window = g_object_ref (dest_window);
          dest = g_object_new (GDK_TYPE_BROADWAY_DRAG_CONTEXT, NULL);
          local->destination = dest;
          dest->display = context->display;
          dest->protocol = GDK_DRAG_PROTO_LOCAL;
          dest->source_window = g_object_ref (context->source_window);
          dest->dest_window = g_object_ref (dest_window);
          dest->targets = g_list_copy (context->targets);
          gdk_drag_context_set_device (dest, context->device);
          g_weak_ref_set (&GDK_BROADWAY_DRAG_CONTEXT (dest)->source, context);
          local_event (dest, dest_window, GDK_DRAG_ENTER, x_root, y_root, time);
        }
      else
        local_event (context, context->source_window, GDK_DRAG_STATUS,
                     x_root, y_root, time);
    }

  if (!local->destination)
    return FALSE;
  if (local->waiting)
    return TRUE;

  local->x_root = x_root;
  local->y_root = y_root;
  context->suggested_action = suggested_action;
  context->actions = possible_actions;
  dest = local->destination;
  dest->suggested_action = suggested_action;
  dest->actions = possible_actions;
  local->waiting = TRUE;
  local_event (dest, dest_window, GDK_DRAG_MOTION, x_root, y_root, time);
  return FALSE;
}

static void
gdk_broadway_drag_context_drag_abort (GdkDragContext *context, guint32 time)
{
  local_leave (context, time);
}

static void
gdk_broadway_drag_context_drag_drop (GdkDragContext *context, guint32 time)
{
  GdkBroadwayDragContext *local = GDK_BROADWAY_DRAG_CONTEXT (context);

  if (!local->destination || local->dropped)
    return;
  local->dropped = TRUE;
  local_event (local->destination, context->dest_window, GDK_DROP_START,
               local->x_root, local->y_root, time);
}

static void
gdk_broadway_drag_context_drag_status (GdkDragContext *context,
                                       GdkDragAction   action,
                                       guint32         time)
{
  GdkDragContext *source = g_weak_ref_get (&GDK_BROADWAY_DRAG_CONTEXT (context)->source);

  context->action = action;
  if (source)
    {
      GdkBroadwayDragContext *local = GDK_BROADWAY_DRAG_CONTEXT (source);
      if (local->destination == context && !local->dropped)
        {
          local->waiting = FALSE;
          source->action = action;
          local_event (source, source->source_window, GDK_DRAG_STATUS,
                       local->x_root, local->y_root, time);
        }
      g_object_unref (source);
    }
}

static void
gdk_broadway_drag_context_drop_finish (GdkDragContext *context,
                                       gboolean        success,
                                       guint32         time)
{
  GdkDragContext *source = g_weak_ref_get (&GDK_BROADWAY_DRAG_CONTEXT (context)->source);

  if (source)
    {
      GdkBroadwayDragContext *local = GDK_BROADWAY_DRAG_CONTEXT (source);
      if (local->destination == context && local->dropped)
        {
          local->success = success;
          g_clear_object (&local->destination);
          local_event (source, source->source_window, GDK_DROP_FINISHED,
                       local->x_root, local->y_root, time);
        }
      g_object_unref (source);
    }
}

static void
gdk_broadway_drag_context_drop_reply (GdkDragContext *context,
                                      gboolean        ok,
                                      guint32         time)
{
  if (!ok)
    gdk_broadway_drag_context_drop_finish (context, FALSE, time);
}

static GdkAtom
gdk_broadway_drag_context_get_selection (GdkDragContext *context)
{
  return gdk_atom_intern_static_string ("VIBEOS_LOCAL_DND");
}

static gboolean
gdk_broadway_drag_context_drop_status (GdkDragContext *context)
{
  return GDK_BROADWAY_DRAG_CONTEXT (context)->success;
}

void
_gdk_broadway_display_init_dnd (GdkDisplay *display)
{
}

static void
gdk_broadway_drag_context_class_init (GdkBroadwayDragContextClass *klass)
{
  GObjectClass *object_class = G_OBJECT_CLASS (klass);
  GdkDragContextClass *context_class = GDK_DRAG_CONTEXT_CLASS (klass);

  object_class->finalize = gdk_broadway_drag_context_finalize;
  context_class->find_window = gdk_broadway_drag_context_find_window;
  context_class->drag_motion = gdk_broadway_drag_context_drag_motion;
  context_class->drag_status = gdk_broadway_drag_context_drag_status;
  context_class->drag_abort = gdk_broadway_drag_context_drag_abort;
  context_class->drag_drop = gdk_broadway_drag_context_drag_drop;
  context_class->drop_reply = gdk_broadway_drag_context_drop_reply;
  context_class->drop_finish = gdk_broadway_drag_context_drop_finish;
  context_class->drop_status = gdk_broadway_drag_context_drop_status;
  context_class->get_selection = gdk_broadway_drag_context_get_selection;
}
