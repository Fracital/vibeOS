
/* vibeOS toplevel registry, broadwayd side: appended to upstream
 * gdk/broadway/broadwayd.c by wasm/xfce/broadway-wasm/
 * patch-broadway-wasm.py. Keeps what each GDK client published about its
 * toplevels, lists them to every manager client that sent
 * WATCH_TOPLEVELS, and carries out TOPLEVEL_ACTION requests.
 * See broadway-toplevel-protocol.h. */

typedef struct {
  guint32 id;
  BroadwayClient *client;
  gboolean is_temp;
  gboolean has_client_state;
  guint32 client_state;
  guint32 type_hint;
  guint32 pid;
  char *title;
  char *app_id;
  char *class_name;
  guint32 icon_width;
  guint32 icon_height;
  guint8 *icon;
  gboolean listed;
} BroadwayToplevel;

static GHashTable *toplevels;
static GList *toplevel_watchers;

static void
toplevel_free (BroadwayToplevel *toplevel)
{
  g_free (toplevel->title);
  g_free (toplevel->app_id);
  g_free (toplevel->class_name);
  g_free (toplevel->icon);
  g_free (toplevel);
}

static BroadwayToplevel *
toplevel_lookup (guint32 id)
{
  return toplevels != NULL ? g_hash_table_lookup (toplevels, GUINT_TO_POINTER (id)) : NULL;
}

static gboolean
toplevel_compute_listed (BroadwayToplevel *toplevel)
{
  gboolean visible = FALSE;

  if (toplevel->is_temp)
    return FALSE;
  if (!broadway_server_toplevel_query (server, toplevel->id, NULL, &visible, NULL, NULL))
    return FALSE;
  /* clients that never published state (unpatched GDK) are listed while
   * their surface is visible */
  if (toplevel->has_client_state)
    return (toplevel->client_state & BROADWAY_TOPLEVEL_STATE_MAPPED) != 0;
  return visible;
}

static void
toplevel_send_info (BroadwayClient   *watcher,
                    BroadwayToplevel *toplevel)
{
  BroadwayReplyToplevel *msg;
  BroadwayRect geometry = { 0, 0, 0, 0 };
  gboolean visible = FALSE, modal = FALSE;
  gint32 transient_for = 0;
  gsize title_length = toplevel->title != NULL ? strlen (toplevel->title) : 0;
  gsize app_id_length = toplevel->app_id != NULL ? strlen (toplevel->app_id) : 0;
  gsize class_length = toplevel->class_name != NULL ? strlen (toplevel->class_name) : 0;
  gsize size;
  guint32 state;

  broadway_server_toplevel_query (server, toplevel->id, &geometry, &visible, &transient_for, &modal);

  if (toplevel->has_client_state)
    state = toplevel->client_state & BROADWAY_TOPLEVEL_CLIENT_STATE_MASK;
  else
    state = visible ? BROADWAY_TOPLEVEL_STATE_MAPPED : 0;
  if (visible)
    state |= BROADWAY_TOPLEVEL_STATE_VISIBLE;
  if (modal)
    state |= BROADWAY_TOPLEVEL_STATE_MODAL;
  if (broadway_server_toplevel_focused (server) == (gint32) toplevel->id)
    state |= BROADWAY_TOPLEVEL_STATE_ACTIVE;

  size = BROADWAY_TOPLEVEL_PAD4 (G_STRUCT_OFFSET (BroadwayReplyToplevel, data)
                                 + title_length + 1 + app_id_length + 1 + class_length + 1);
  msg = g_malloc0 (size);
  msg->id = toplevel->id;
  msg->client_id = toplevel->client->id;
  msg->pid = toplevel->pid;
  msg->state = state;
  msg->type_hint = toplevel->type_hint;
  msg->transient_for = transient_for;
  msg->x = geometry.x;
  msg->y = geometry.y;
  msg->width = geometry.width;
  msg->height = geometry.height;
  msg->workspace = 0;
  msg->title_length = title_length;
  msg->app_id_length = app_id_length;
  msg->class_length = class_length;
  if (title_length > 0)
    memcpy (msg->data, toplevel->title, title_length);
  if (app_id_length > 0)
    memcpy (msg->data + title_length + 1, toplevel->app_id, app_id_length);
  if (class_length > 0)
    memcpy (msg->data + title_length + 1 + app_id_length + 1, toplevel->class_name, class_length);

  send_reply (watcher, NULL, (BroadwayReply *) msg, size, BROADWAY_REPLY_TOPLEVEL);
  g_free (msg);
}

static void
toplevel_send_icon (BroadwayClient   *watcher,
                    BroadwayToplevel *toplevel)
{
  BroadwayReplyToplevelIcon *msg;
  gsize bytes = (gsize) toplevel->icon_width * toplevel->icon_height * 4;
  gsize size = BROADWAY_TOPLEVEL_PAD4 (G_STRUCT_OFFSET (BroadwayReplyToplevelIcon, data) + bytes);

  msg = g_malloc0 (size);
  msg->id = toplevel->id;
  msg->width = toplevel->icon_width;
  msg->height = toplevel->icon_height;
  if (bytes > 0)
    memcpy (msg->data, toplevel->icon, bytes);
  send_reply (watcher, NULL, (BroadwayReply *) msg, size, BROADWAY_REPLY_TOPLEVEL_ICON);
  g_free (msg);
}

static void
toplevel_send_removed (BroadwayClient *watcher,
                       guint32         id)
{
  BroadwayReplyToplevelRemoved msg;

  msg.id = id;
  send_reply (watcher, NULL, (BroadwayReply *) &msg, sizeof (msg), BROADWAY_REPLY_TOPLEVEL_REMOVED);
}

static void
toplevel_send_stacking (BroadwayClient *watcher)
{
  BroadwayReplyToplevelStacking *msg;
  guint32 n_all = 0, n = 0, i;
  guint32 *all = broadway_server_toplevel_stacking (server, &n_all);
  gint32 focused = broadway_server_toplevel_focused (server);
  BroadwayToplevel *active = toplevel_lookup (focused);
  gsize size = G_STRUCT_OFFSET (BroadwayReplyToplevelStacking, ids) + (n_all + 1) * sizeof (guint32);

  msg = g_malloc0 (size);
  for (i = 0; i < n_all; i++)
    {
      BroadwayToplevel *toplevel = toplevel_lookup (all[i]);

      if (toplevel != NULL && toplevel->listed)
        msg->ids[n++] = all[i];
    }
  msg->n_ids = n;
  msg->active_id = active != NULL && active->listed ? (guint32) focused : 0;
  broadway_server_get_screen_size (server, &msg->screen_width, &msg->screen_height);
  size = G_STRUCT_OFFSET (BroadwayReplyToplevelStacking, ids) + MAX (n, 1) * sizeof (guint32);
  send_reply (watcher, NULL, (BroadwayReply *) msg, size, BROADWAY_REPLY_TOPLEVEL_STACKING);
  g_free (msg);
  g_free (all);
}

/* The toplevel the last TOPLEVEL_ACTION ACTIVATE named (a tasklist, Docklike
 * or window list click), until the page takes it. broadwayd's focus also
 * moves for GTK's own reasons (a dialog closing gives its parent the
 * focus), which the page does not follow while an HTML window is active;
 * an activation request is a window manager's _NET_ACTIVE_WINDOW from a
 * pager, which xfwm4 always honors. */
static guint32 toplevel_activation;

/* TRUE once for ID after an activation of ID. A stacking reply the page
 * still had queued from before the request leaves the request in place. */
__attribute__ ((used)) gboolean
broadway_wasm_toplevels_take_activation (guint32 id)
{
  if (id == 0 || id != toplevel_activation)
    return FALSE;
  toplevel_activation = 0;
  return TRUE;
}

static void
toplevels_send_stacking_all (void)
{
  GList *l;

  for (l = toplevel_watchers; l != NULL; l = l->next)
    toplevel_send_stacking (l->data);
}

/* An EWMH window manager moves the focus off a window that gets minimized
 * (xfwm4: to the next window down the stack). Otherwise the tasklist would
 * still see the minimized window as the active one and minimize it again
 * instead of restoring it. */
static void
toplevel_focus_after_minimize (BroadwayToplevel *minimized)
{
  guint32 n = 0, i;
  guint32 *ids;
  gint32 next = -1;

  if (broadway_server_toplevel_focused (server) != (gint32) minimized->id)
    return;
  ids = broadway_server_toplevel_stacking (server, &n);
  /* the stacking list is bottom-most first */
  for (i = n; i > 0 && next == -1; i--)
    {
      BroadwayToplevel *toplevel = toplevel_lookup (ids[i - 1]);
      gboolean visible = FALSE;

      if (toplevel == NULL || toplevel == minimized || !toplevel->listed
          || !broadway_toplevels_server_takes_click_focus (toplevel->id)
          || (toplevel->has_client_state && (toplevel->client_state & BROADWAY_TOPLEVEL_STATE_MINIMIZED)))
        continue;
      if (broadway_server_toplevel_query (server, toplevel->id, NULL, &visible, NULL, NULL) && visible)
        next = toplevel->id;
    }
  g_free (ids);
  broadway_server_focus_window (server, next);
  broadway_server_flush (server);
}

/* Recomputes whether a toplevel is listed and tells every manager. */
static void
toplevel_update (BroadwayToplevel *toplevel)
{
  gboolean listed = toplevel_compute_listed (toplevel);
  gboolean was_listed = toplevel->listed;
  GList *l;

  toplevel->listed = listed;
  for (l = toplevel_watchers; l != NULL; l = l->next)
    {
      if (listed)
        {
          toplevel_send_info (l->data, toplevel);
          if (!was_listed && toplevel->icon != NULL)
            toplevel_send_icon (l->data, toplevel);
        }
      else if (was_listed)
        toplevel_send_removed (l->data, toplevel->id);
    }
  if (listed != was_listed)
    toplevels_send_stacking_all ();
}

static void
toplevels_window_created (BroadwayClient *client,
                          guint32         id,
                          gboolean        is_temp)
{
  BroadwayToplevel *toplevel;

  if (toplevels == NULL)
    toplevels = g_hash_table_new_full (NULL, NULL, NULL, (GDestroyNotify) toplevel_free);

  toplevel = g_new0 (BroadwayToplevel, 1);
  toplevel->id = id;
  toplevel->client = client;
  toplevel->is_temp = is_temp;
  g_hash_table_insert (toplevels, GUINT_TO_POINTER (id), toplevel);
}

static void
toplevels_window_destroyed (guint32 id)
{
  BroadwayToplevel *toplevel = toplevel_lookup (id);
  gboolean was_listed;
  GList *l;

  if (toplevel == NULL)
    return;

  was_listed = toplevel->listed;
  if (was_listed)
    for (l = toplevel_watchers; l != NULL; l = l->next)
      toplevel_send_removed (l->data, id);
  g_hash_table_remove (toplevels, GUINT_TO_POINTER (id));
  if (was_listed)
    toplevels_send_stacking_all ();
}

static void
toplevels_window_changed (guint32 id)
{
  BroadwayToplevel *toplevel = toplevel_lookup (id);

  if (toplevel != NULL)
    toplevel_update (toplevel);
}

static void
toplevels_client_gone (BroadwayClient *client)
{
  toplevel_watchers = g_list_remove (toplevel_watchers, client);
}

void
broadway_toplevels_server_notify (gint32  id,
                                  guint32 changes)
{
  BroadwayToplevel *toplevel = id > 0 ? toplevel_lookup (id) : NULL;

  if (toplevel != NULL && toplevel->listed)
    {
      GList *l;

      for (l = toplevel_watchers; l != NULL; l = l->next)
        toplevel_send_info (l->data, toplevel);
    }
  if (changes & (BROADWAY_TOPLEVELS_CHANGED_FOCUS | BROADWAY_TOPLEVELS_CHANGED_STACKING
                 | BROADWAY_TOPLEVELS_CHANGED_SCREEN))
    toplevels_send_stacking_all ();
  if (changes & BROADWAY_TOPLEVELS_CHANGED_SCALE)
    toplevels_send_screen_scale (-1, TRUE);
}

/* client_id -1 is every client. A new client starts at scale 1, so it only
 * needs the event when the scale is not 1. */
static void
toplevels_send_screen_scale (gint32   client_id,
                             gboolean always)
{
  BroadwayInputMsg ev;
  BroadwayInputScreenScale *msg = (BroadwayInputScreenScale *) &ev;
  guint32 scale = broadway_server_get_screen_scale (server);

  if (!always && scale == 1)
    return;
  memset (&ev, 0, sizeof (ev));
  msg->base.type = BROADWAY_EVENT_SCREEN_SCALE;
  msg->base.serial = broadway_server_get_next_serial (server) - 1;
  msg->base.time = broadway_server_get_last_seen_time (server);
  msg->scale = scale;
  broadway_events_got_input (&ev, client_id);
}

/* An EWMH window manager (xfwm4) never focuses or raises a dock or desktop
 * window because it was clicked; broadway-server.c asks before it does. */
gboolean
broadway_toplevels_server_takes_click_focus (gint32 id)
{
  BroadwayToplevel *toplevel = id > 0 ? toplevel_lookup (id) : NULL;

  /* GdkWindowTypeHint values; broadwayd does not link GDK */
  enum { TYPE_HINT_DOCK = 6, TYPE_HINT_DESKTOP = 7 };

  if (toplevel == NULL)
    return TRUE;
  return toplevel->type_hint != TYPE_HINT_DOCK && toplevel->type_hint != TYPE_HINT_DESKTOP;
}

/* Text fields are NUL-terminated inside the request; never trust lengths
 * beyond the request size. */
static char *
toplevel_request_string (BroadwayRequest *request,
                         guint64          offset,
                         guint32          length)
{
  guint64 size = request->base.size;

  if (offset >= size)
    return g_strdup ("");
  length = (guint32) MIN ((guint64) length, size - offset);
  length = MIN (length, BROADWAY_TOPLEVEL_TEXT_MAX);
  return g_utf8_make_valid ((const char *) request + offset, length);
}

static void
toplevel_send_wm_request (BroadwayToplevel *toplevel,
                          guint32           action,
                          gint32            x,
                          gint32            y,
                          gint32            width,
                          gint32            height)
{
  BroadwayInputMsg ev;
  BroadwayInputWmRequest *request = (BroadwayInputWmRequest *) &ev;

  memset (&ev, 0, sizeof (ev));
  request->base.type = BROADWAY_EVENT_WM_REQUEST;
  request->base.serial = broadway_server_get_next_serial (server) - 1;
  request->base.time = broadway_server_get_last_seen_time (server);
  request->id = toplevel->id;
  request->action = action;
  request->x = x;
  request->y = y;
  request->width = width;
  request->height = height;
  broadway_events_got_input (&ev, toplevel->client->id);
}

static void
toplevels_handle_action (BroadwayRequestToplevelAction *request)
{
  BroadwayToplevel *toplevel = toplevel_lookup (request->id);
  BroadwayInputMsg ev;

  if (toplevel == NULL || toplevel->is_temp)
    return;

  switch (request->action)
    {
    case BROADWAY_TOPLEVEL_ACTION_CLEAR_FOCUS:
      /* A page can lose keyboard focus without another Broadway toplevel
       * receiving it. Do not clear a newer focus or a popup's key grab. */
      if (broadway_server_toplevel_focused (server) == (gint32) toplevel->id)
        {
          toplevel_activation = 0;
          broadway_server_focus_window (server, -1);
          broadway_server_flush (server);
        }
      break;
    case BROADWAY_TOPLEVEL_ACTION_ACTIVATE:
      if (toplevel->client_state & BROADWAY_TOPLEVEL_STATE_MINIMIZED)
        toplevel_send_wm_request (toplevel, BROADWAY_TOPLEVEL_ACTION_UNMINIMIZE, 0, 0, 0, 0);
      broadway_server_window_raise (server, toplevel->id);
      broadway_server_focus_window (server, toplevel->id);
      toplevel_activation = toplevel->id;
      /* the page learns of the activation from a stacking reply, which a
       * window that already had broadwayd's focus would not get */
      toplevels_send_stacking_all ();
      broadway_server_flush (server);
      break;
    case BROADWAY_TOPLEVEL_ACTION_CLOSE:
      /* exactly what broadway.js sends when a browser window is closed */
      memset (&ev, 0, sizeof (ev));
      ev.base.type = BROADWAY_EVENT_DELETE_NOTIFY;
      ev.base.serial = broadway_server_get_next_serial (server) - 1;
      ev.base.time = broadway_server_get_last_seen_time (server);
      ev.delete_notify.id = toplevel->id;
      broadway_events_got_input (&ev, toplevel->client->id);
      break;
    case BROADWAY_TOPLEVEL_ACTION_MINIMIZE:
    case BROADWAY_TOPLEVEL_ACTION_UNMINIMIZE:
    case BROADWAY_TOPLEVEL_ACTION_MAXIMIZE:
    case BROADWAY_TOPLEVEL_ACTION_UNMAXIMIZE:
    case BROADWAY_TOPLEVEL_ACTION_FULLSCREEN:
    case BROADWAY_TOPLEVEL_ACTION_UNFULLSCREEN:
    case BROADWAY_TOPLEVEL_ACTION_MOVE_RESIZE:
    case BROADWAY_TOPLEVEL_ACTION_SET_SKIP_TASKBAR:
    case BROADWAY_TOPLEVEL_ACTION_SET_SKIP_PAGER:
      toplevel_send_wm_request (toplevel, request->action,
                                request->x, request->y, request->width, request->height);
      break;
    default:
      g_warning ("Unknown toplevel action %u", request->action);
      break;
    }
}

static void
toplevels_handle_watch (BroadwayClient  *client,
                        BroadwayRequest *request)
{
  BroadwayReplyToplevelsDone done;
  guint32 n_all = 0, i;
  guint32 *all;

  if (g_list_find (toplevel_watchers, client) == NULL)
    toplevel_watchers = g_list_append (toplevel_watchers, client);

  done.version = BROADWAY_TOPLEVEL_PROTOCOL_VERSION;
  done.n_toplevels = 0;
  all = broadway_server_toplevel_stacking (server, &n_all);
  for (i = 0; i < n_all; i++)
    {
      BroadwayToplevel *toplevel = toplevel_lookup (all[i]);

      if (toplevel == NULL)
        continue;
      toplevel->listed = toplevel_compute_listed (toplevel);
      if (!toplevel->listed)
        continue;
      toplevel_send_info (client, toplevel);
      if (toplevel->icon != NULL)
        toplevel_send_icon (client, toplevel);
      done.n_toplevels++;
    }
  g_free (all);
  toplevel_send_stacking (client);
  send_reply (client, request, (BroadwayReply *) &done, sizeof (done), BROADWAY_REPLY_TOPLEVELS_DONE);
}

static void
toplevels_handle_request (BroadwayClient  *client,
                          BroadwayRequest *request)
{
  BroadwayToplevel *toplevel = NULL;
  GList *l;

  switch (request->base.type)
    {
    case BROADWAY_REQUEST_SET_TITLE:
    case BROADWAY_REQUEST_SET_APP_ID:
    case BROADWAY_REQUEST_SET_ICON:
    case BROADWAY_REQUEST_SET_TOPLEVEL_STATE:
      /* ids follow the base in all four; a client may only describe the
       * windows it created */
      toplevel = toplevel_lookup (((BroadwayRequestSetTitle *) request)->id);
      if (toplevel == NULL || toplevel->client != client)
        return;
      break;
    default:
      break;
    }

  switch (request->base.type)
    {
    case BROADWAY_REQUEST_SET_TITLE:
      {
        BroadwayRequestSetTitle *msg = (BroadwayRequestSetTitle *) request;

        g_free (toplevel->title);
        toplevel->title = toplevel_request_string (request, G_STRUCT_OFFSET (BroadwayRequestSetTitle, data),
                                                   msg->length);
        toplevel_update (toplevel);
      }
      break;
    case BROADWAY_REQUEST_SET_APP_ID:
      {
        BroadwayRequestSetAppId *msg = (BroadwayRequestSetAppId *) request;

        g_free (toplevel->app_id);
        g_free (toplevel->class_name);
        toplevel->pid = msg->pid;
        guint64 offset = G_STRUCT_OFFSET (BroadwayRequestSetAppId, data);

        toplevel->app_id = toplevel_request_string (request, offset, msg->app_id_length);
        toplevel->class_name = toplevel_request_string (request, offset + (guint64) msg->app_id_length + 1,
                                                        msg->class_length);
        toplevel_update (toplevel);
      }
      break;
    case BROADWAY_REQUEST_SET_ICON:
      {
        BroadwayRequestSetIcon *msg = (BroadwayRequestSetIcon *) request;
        gsize bytes = (gsize) msg->width * msg->height * 4;

        g_clear_pointer (&toplevel->icon, g_free);
        toplevel->icon_width = toplevel->icon_height = 0;
        if (msg->width > 0 && msg->height > 0
            && msg->width <= BROADWAY_TOPLEVEL_ICON_MAX && msg->height <= BROADWAY_TOPLEVEL_ICON_MAX
            && G_STRUCT_OFFSET (BroadwayRequestSetIcon, data) + bytes <= request->base.size)
          {
            toplevel->icon = g_memdup2 (msg->data, bytes);
            toplevel->icon_width = msg->width;
            toplevel->icon_height = msg->height;
          }
        if (toplevel->listed)
          for (l = toplevel_watchers; l != NULL; l = l->next)
            toplevel_send_icon (l->data, toplevel);
      }
      break;
    case BROADWAY_REQUEST_SET_TOPLEVEL_STATE:
      {
        BroadwayRequestSetToplevelState *msg = (BroadwayRequestSetToplevelState *) request;

        toplevel->has_client_state = TRUE;
        toplevel->client_state = msg->state & BROADWAY_TOPLEVEL_CLIENT_STATE_MASK;
        toplevel->type_hint = msg->type_hint;
        toplevel_update (toplevel);
        if (toplevel->client_state & BROADWAY_TOPLEVEL_STATE_MINIMIZED)
          toplevel_focus_after_minimize (toplevel);
      }
      break;
    case BROADWAY_REQUEST_WATCH_TOPLEVELS:
      toplevels_handle_watch (client, request);
      break;
    case BROADWAY_REQUEST_TOPLEVEL_ACTION:
      toplevels_handle_action ((BroadwayRequestToplevelAction *) request);
      break;
    default:
      break;
    }
}

/* Read-only view of the registry for tests on the page (the Chromium
 * smokes): every toplevel broadwayd knows, as JSON. The returned string is
 * owned by this function and valid until the next call. */
static void
toplevels_json_string (GString    *out,
                       const char *value)
{
  const char *p;

  if (value == NULL)
    {
      g_string_append (out, "null");
      return;
    }
  g_string_append_c (out, '"');
  for (p = value; *p != '\0'; p++)
    {
      guchar c = (guchar) *p;

      if (c == '"' || c == '\\')
        g_string_append_printf (out, "\\%c", c);
      else if (c < 0x20)
        g_string_append_printf (out, "\\u%04x", c);
      else
        g_string_append_c (out, c);
    }
  g_string_append_c (out, '"');
}

__attribute__ ((used)) const char *
broadway_wasm_toplevels_json (void)
{
  static char *json;
  GString *out = g_string_new ("[");
  GHashTableIter iter;
  gpointer value;
  gboolean first = TRUE;

  g_free (json);
  if (toplevels != NULL)
    {
      g_hash_table_iter_init (&iter, toplevels);
      while (g_hash_table_iter_next (&iter, NULL, &value))
        {
          BroadwayToplevel *toplevel = value;
          BroadwayRect geometry = { 0, 0, 0, 0 };
          gboolean visible = FALSE, modal = FALSE;
          gint32 transient_for = 0;

          broadway_server_toplevel_query (server, toplevel->id, &geometry, &visible, &transient_for, &modal);
          g_string_append_printf (out, "%s{\"id\":%u,\"client\":%u,\"temp\":%s,\"listed\":%s,\"visible\":%s,"
                                  "\"modal\":%s,\"transient_for\":%d,\"type_hint\":%u,\"state\":%u,"
                                  "\"x\":%d,\"y\":%d,\"width\":%d,\"height\":%d,\"title\":",
                                  first ? "" : ",", toplevel->id, toplevel->client->id,
                                  toplevel->is_temp ? "true" : "false",
                                  toplevel->listed ? "true" : "false",
                                  visible ? "true" : "false", modal ? "true" : "false",
                                  transient_for, toplevel->type_hint,
                                  toplevel->has_client_state ? toplevel->client_state : 0,
                                  geometry.x, geometry.y, geometry.width, geometry.height);
          toplevels_json_string (out, toplevel->title);
          g_string_append (out, ",\"app_id\":");
          toplevels_json_string (out, toplevel->app_id);
          g_string_append_printf (out, ",\"focused\":%s}",
                                  broadway_server_toplevel_focused (server) == (gint32) toplevel->id ? "true" : "false");
          first = FALSE;
        }
    }
  g_string_append_c (out, ']');
  json = g_string_free (out, FALSE);
  return json;
}
