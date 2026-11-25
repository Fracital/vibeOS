
/* vibeOS toplevel registry, display server side: appended to upstream
 * gdk/broadway/broadway-server.c by wasm/xfce/broadway-wasm/
 * patch-broadway-wasm.py. Read-only views of the window table for
 * broadwayd.c. See broadway-toplevel-protocol.h. */

gboolean
broadway_server_toplevel_query (BroadwayServer *server,
                                gint32          id,
                                BroadwayRect   *geometry,
                                gboolean       *visible,
                                gint32         *transient_for,
                                gboolean       *modal_hint)
{
  BroadwayWindow *window;

  if (id == 0)
    return FALSE;
  window = g_hash_table_lookup (server->id_ht, GINT_TO_POINTER (id));
  if (window == NULL)
    return FALSE;

  if (geometry != NULL)
    {
      geometry->x = window->x;
      geometry->y = window->y;
      geometry->width = window->width;
      geometry->height = window->height;
    }
  if (visible != NULL)
    *visible = window->visible;
  if (transient_for != NULL)
    *transient_for = window->transient_for > 0 ? window->transient_for : 0;
  if (modal_hint != NULL)
    *modal_hint = window->modal_hint;
  return TRUE;
}

/* Every window id except the root, bottom-most first. */
guint32 *
broadway_server_toplevel_stacking (BroadwayServer *server,
                                   guint32        *n_ids)
{
  guint32 *ids = g_new (guint32, g_list_length (server->toplevels) + 1);
  guint32 n = 0;
  GList *l;

  for (l = server->toplevels; l != NULL; l = l->next)
    {
      BroadwayWindow *window = l->data;

      if (window->id != 0)
        ids[n++] = window->id;
    }
  *n_ids = n;
  return ids;
}

/* 0 while a menu or popup holds the keys: the focus stays on the window
 * the menu opened from (patch-broadway-wasm.py), but pagers and the page
 * saw no active window while a menu was up when the menu had the focus,
 * and the page still moves the keyboard to the panel canvas on that 0. */
gint32
broadway_server_toplevel_focused (BroadwayServer *server)
{
  if (server->key_window_id > 0)
    return 0;
  return server->focused_window_id > 0 ? server->focused_window_id : 0;
}

/* broadway_screen_scale is set by parse_input_message () from the browser's
 * SCREEN_SIZE_CHANGED input. */
guint32
broadway_server_get_screen_scale (BroadwayServer *server)
{
  return broadway_screen_scale;
}
