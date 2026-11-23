/*
 * A tasklist built on libxfce4windowing's public API, running on the
 * vibeOS Broadway display in the browser.
 *
 * The GTK windows are ordinary toplevels of this module's GDK Broadway
 * client. The tasklist gets every toplevel from xfw_screen_get_default ()
 * alone, that is from libxfce4windowing's own broadwayd connection, which
 * broadwayd treats as a separate client (it would list another process's
 * windows the same way): XfwScreen::window-opened,
 * ::window-closed, ::active-window-changed, ::window-stacking-changed and
 * the XfwWindow signals keep its rows current, and its buttons call
 * xfw_window_activate (), xfw_window_set_minimized (),
 * xfw_window_set_maximized (), xfw_window_set_geometry () and
 * xfw_window_close (). Nothing in the tasklist talks to the other windows
 * through GTK.
 *
 * vibeos_xfw_snapshot () returns the tasklist's view (and, separately, what
 * the GTK windows themselves report) as JSON for the Chromium smoke test.
 */
#include <stdio.h>
#include <string.h>

#include <gtk/gtk.h>
#include <libxfce4windowing/libxfce4windowing.h>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#else
#define EMSCRIPTEN_KEEPALIVE
#endif

#define say(...) do { printf ("vibeos-xfw: "); printf (__VA_ARGS__); printf ("\n"); fflush (stdout); } while (0)

typedef struct {
  const char *label;
  GtkWidget *window;
  int delete_events;
  gboolean destroyed;
} DemoWindow;

typedef struct {
  XfwWindow *window;
  GtkWidget *box;
  GtkWidget *activate;
  GtkWidget *minimize;
  GtkWidget *maximize;
  GtkWidget *move;
  GtkWidget *close;
} Row;

enum { ALPHA, BETA, GAMMA, DELTA, N_DEMO };

static DemoWindow demo[N_DEMO] = {
  { "Alpha" }, { "Beta" }, { "Gamma" }, { "Delta" },
};
static XfwScreen *xscreen;
static GtkWidget *tasklist;
static GtkWidget *rows_box;
static GtkWidget *new_button;
static GtkWidget *rename_button;
static GtkWidget *desktop_button;
static GHashTable *rows;
static GString *snapshot;
static GPtrArray *event_log;

static struct {
  int opened;
  int closed;
  int active_changed;
  int stacking_changed;
  int name_changed;
  int state_changed;
  int geometry_changed;
  int icon_changed;
  int action_errors;
} counts;

static void
log_event (const char *format, ...)
{
  va_list args;
  char *text;

  va_start (args, format);
  text = g_strdup_vprintf (format, args);
  va_end (args);
  say ("%s", text);
  g_ptr_array_add (event_log, text);
}

static const char *
window_name (XfwWindow *window)
{
  const char *name = window != NULL ? xfw_window_get_name (window) : NULL;
  return name != NULL ? name : "";
}

static void
report_error (const char *what, XfwWindow *window, GError *error)
{
  counts.action_errors++;
  log_event ("%s \"%s\" failed: %s", what, window_name (window), error->message);
  g_error_free (error);
}

/* ---- tasklist buttons: libxfce4windowing calls only ---- */

static void
on_activate (GtkButton *button, Row *row)
{
  GError *error = NULL;

  if (!xfw_window_activate (row->window, NULL, gtk_get_current_event_time (), &error))
    report_error ("activate", row->window, error);
  else
    log_event ("requested activate \"%s\"", window_name (row->window));
}

static void
on_minimize (GtkButton *button, Row *row)
{
  gboolean minimized = (xfw_window_get_state (row->window) & XFW_WINDOW_STATE_MINIMIZED) != 0;
  GError *error = NULL;

  if (!xfw_window_set_minimized (row->window, !minimized, &error))
    report_error ("minimize", row->window, error);
  else
    log_event ("requested %s \"%s\"", minimized ? "unminimize" : "minimize", window_name (row->window));
}

static void
on_maximize (GtkButton *button, Row *row)
{
  gboolean maximized = (xfw_window_get_state (row->window) & XFW_WINDOW_STATE_MAXIMIZED) != 0;
  GError *error = NULL;

  if (!xfw_window_set_maximized (row->window, !maximized, &error))
    report_error ("maximize", row->window, error);
  else
    log_event ("requested %s \"%s\"", maximized ? "unmaximize" : "maximize", window_name (row->window));
}

static void
on_move (GtkButton *button, Row *row)
{
  /* wider than the natural width of the demo windows, which GTK would
   * otherwise enforce */
  GdkRectangle rect = { 30, 330, 520, 200 };
  GError *error = NULL;

  if (!xfw_window_set_geometry (row->window, &rect, &error))
    report_error ("set_geometry", row->window, error);
  else
    log_event ("requested geometry %d,%d %dx%d for \"%s\"", rect.x, rect.y, rect.width, rect.height,
               window_name (row->window));
}

static void
on_close (GtkButton *button, Row *row)
{
  GError *error = NULL;

  if (!xfw_window_close (row->window, gtk_get_current_event_time (), &error))
    report_error ("close", row->window, error);
  else
    log_event ("requested close \"%s\"", window_name (row->window));
}

static void
on_show_desktop (GtkButton *button, gpointer data)
{
  gboolean show = !xfw_screen_get_show_desktop (xscreen);

  xfw_screen_set_show_desktop (xscreen, show);
  log_event ("requested show-desktop %d", show);
}

/* ---- XfwWindow and XfwScreen signals ---- */

static void
row_update (Row *row)
{
  XfwWindowState state = xfw_window_get_state (row->window);
  char *label = g_strdup_printf ("%s%s", (state & XFW_WINDOW_STATE_ACTIVE) ? "* " : "", window_name (row->window));

  gtk_button_set_label (GTK_BUTTON (row->activate), label);
  gtk_button_set_label (GTK_BUTTON (row->minimize), (state & XFW_WINDOW_STATE_MINIMIZED) ? "restore" : "min");
  gtk_button_set_label (GTK_BUTTON (row->maximize), (state & XFW_WINDOW_STATE_MAXIMIZED) ? "unmax" : "max");
  g_free (label);
}

static void
on_name_changed (XfwWindow *window, Row *row)
{
  counts.name_changed++;
  log_event ("name-changed \"%s\"", window_name (window));
  row_update (row);
}

static void
on_state_changed (XfwWindow *window, XfwWindowState changed, XfwWindowState state, Row *row)
{
  counts.state_changed++;
  log_event ("state-changed \"%s\" changed=0x%x state=0x%x", window_name (window), changed, state);
  row_update (row);
}

static void
on_geometry_changed (XfwWindow *window, Row *row)
{
  GdkRectangle *geometry = xfw_window_get_geometry (window);

  counts.geometry_changed++;
  log_event ("geometry-changed \"%s\" %d,%d %dx%d", window_name (window),
             geometry->x, geometry->y, geometry->width, geometry->height);
}

static void
on_icon_changed (XfwWindow *window, Row *row)
{
  counts.icon_changed++;
}

static gboolean
listed (XfwWindow *window)
{
  return (xfw_window_get_state (window) & XFW_WINDOW_STATE_SKIP_TASKLIST) == 0;
}

static GtkWidget *
row_button (Row *row, GtkWidget *box, const char *label, GCallback callback)
{
  GtkWidget *button = gtk_button_new_with_label (label);

  g_signal_connect (button, "clicked", callback, row);
  gtk_box_pack_start (GTK_BOX (box), button, FALSE, FALSE, 0);
  return button;
}

static void
row_add (XfwWindow *window)
{
  Row *row;

  if (g_hash_table_contains (rows, window) || !listed (window))
    return;

  row = g_new0 (Row, 1);
  row->window = window;
  row->box = gtk_box_new (GTK_ORIENTATION_HORIZONTAL, 4);
  row->activate = row_button (row, row->box, "", G_CALLBACK (on_activate));
  gtk_widget_set_size_request (row->activate, 150, -1);
  row->minimize = row_button (row, row->box, "min", G_CALLBACK (on_minimize));
  row->maximize = row_button (row, row->box, "max", G_CALLBACK (on_maximize));
  row->move = row_button (row, row->box, "move", G_CALLBACK (on_move));
  row->close = row_button (row, row->box, "close", G_CALLBACK (on_close));
  gtk_box_pack_start (GTK_BOX (rows_box), row->box, FALSE, FALSE, 0);
  gtk_widget_show_all (row->box);
  g_hash_table_insert (rows, window, row);

  g_signal_connect (window, "name-changed", G_CALLBACK (on_name_changed), row);
  g_signal_connect (window, "state-changed", G_CALLBACK (on_state_changed), row);
  g_signal_connect (window, "geometry-changed", G_CALLBACK (on_geometry_changed), row);
  g_signal_connect (window, "icon-changed", G_CALLBACK (on_icon_changed), row);
  row_update (row);
}

static void
row_remove (XfwWindow *window)
{
  Row *row = g_hash_table_lookup (rows, window);

  if (row == NULL)
    return;
  g_signal_handlers_disconnect_by_data (window, row);
  gtk_widget_destroy (row->box);
  g_hash_table_remove (rows, window);
  g_free (row);
}

static void
on_window_opened (XfwScreen *screen, XfwWindow *window, gpointer data)
{
  counts.opened++;
  log_event ("window-opened \"%s\" app \"%s\"", window_name (window),
             xfw_application_get_name (xfw_window_get_application (window)));
  row_add (window);
}

static void
on_window_closed (XfwScreen *screen, XfwWindow *window, gpointer data)
{
  counts.closed++;
  log_event ("window-closed \"%s\"", window_name (window));
  row_remove (window);
}

static void
on_active_window_changed (XfwScreen *screen, XfwWindow *previous, gpointer data)
{
  counts.active_changed++;
  log_event ("active-window-changed \"%s\" -> \"%s\"", window_name (previous),
             window_name (xfw_screen_get_active_window (screen)));
}

static void
on_stacking_changed (XfwScreen *screen, gpointer data)
{
  counts.stacking_changed++;
}

/* ---- the GTK applications the tasklist manages ---- */

static gboolean
on_delete (GtkWidget *widget, GdkEvent *event, DemoWindow *window)
{
  window->delete_events++;
  say ("gtk delete-event on %s", window->label);
  return FALSE;
}

static void
on_destroy (GtkWidget *widget, DemoWindow *window)
{
  window->destroyed = TRUE;
  window->window = NULL;
  say ("gtk destroyed %s", window->label);
}

static GdkPixbuf *
make_icon (guint32 rgba)
{
  GdkPixbuf *pixbuf = gdk_pixbuf_new (GDK_COLORSPACE_RGB, TRUE, 8, 32, 32);

  gdk_pixbuf_fill (pixbuf, rgba);
  return pixbuf;
}

static void
demo_window_new (DemoWindow *window, GdkScreen *screen, int x, int y, guint32 icon_rgba)
{
  GtkWidget *box, *label;
  char *title = g_strdup_printf ("%s window", window->label);
  char *text = g_strdup_printf ("%s: a GTK window managed through libxfce4windowing", window->label);

  window->window = gtk_window_new (GTK_WINDOW_TOPLEVEL);
  if (screen != NULL)
    gtk_window_set_screen (GTK_WINDOW (window->window), screen);
  gtk_window_set_title (GTK_WINDOW (window->window), title);
  gtk_window_set_default_size (GTK_WINDOW (window->window), 300, 140);
  gtk_window_move (GTK_WINDOW (window->window), x, y);
  if (icon_rgba != 0)
    {
      GdkPixbuf *icon = make_icon (icon_rgba);
      gtk_window_set_icon (GTK_WINDOW (window->window), icon);
      g_object_unref (icon);
    }
  box = gtk_box_new (GTK_ORIENTATION_VERTICAL, 6);
  gtk_container_set_border_width (GTK_CONTAINER (box), 12);
  label = gtk_label_new (text);
  gtk_box_pack_start (GTK_BOX (box), label, FALSE, FALSE, 0);
  gtk_container_add (GTK_CONTAINER (window->window), box);
  g_signal_connect (window->window, "delete-event", G_CALLBACK (on_delete), window);
  g_signal_connect (window->window, "destroy", G_CALLBACK (on_destroy), window);
  gtk_widget_show_all (window->window);
  g_free (title);
  g_free (text);
}

static void
on_new_window (GtkButton *button, gpointer data)
{
  if (demo[DELTA].window == NULL && !demo[DELTA].destroyed)
    demo_window_new (&demo[DELTA], NULL, 60, 200, 0);
}

/* changes a title from inside its own application; the tasklist hears of
 * it from broadwayd */
static void
on_rename (GtkButton *button, gpointer data)
{
  if (demo[ALPHA].window != NULL)
    gtk_window_set_title (GTK_WINDOW (demo[ALPHA].window), "Alpha renamed");
}

/* ---- snapshot for the Chromium smoke ---- */

static void
json_string (GString *out, const char *text)
{
  g_string_append_c (out, '"');
  for (const char *p = text != NULL ? text : ""; *p != '\0'; p++)
    {
      if (*p == '"' || *p == '\\')
        g_string_append_printf (out, "\\%c", *p);
      else if ((guchar) *p < 0x20)
        g_string_append_printf (out, "\\u%04x", (guchar) *p);
      else
        g_string_append_c (out, *p);
    }
  g_string_append_c (out, '"');
}

static void
json_center (GString *out, const char *key, GtkWidget *widget)
{
  GtkAllocation allocation;
  GtkWidget *toplevel;
  int x = -1, y = -1;

  if (widget != NULL && gtk_widget_get_mapped (widget))
    {
      int tx, ty;

      gtk_widget_get_allocation (widget, &allocation);
      toplevel = gtk_widget_get_toplevel (widget);
      if (gtk_widget_translate_coordinates (widget, toplevel, allocation.width / 2, allocation.height / 2, &tx, &ty))
        gdk_window_get_root_coords (gtk_widget_get_window (toplevel), tx, ty, &x, &y);
    }
  g_string_append_printf (out, "\"%s\":[%d,%d]", key, x, y);
}

EMSCRIPTEN_KEEPALIVE const char *
vibeos_xfw_snapshot (void)
{
  GString *out = snapshot;
  GList *l;
  gboolean first;

  g_string_truncate (out, 0);
  if (xscreen == NULL)
    {
      g_string_append (out, "null");
      return out->str;
    }

  g_string_append_printf (out, "{\"windowing\":%d,\"show_desktop\":%s,", xfw_windowing_get (),
                          xfw_screen_get_show_desktop (xscreen) ? "true" : "false");
  g_string_append_printf (out, "\"counts\":{\"opened\":%d,\"closed\":%d,\"active_changed\":%d,"
                               "\"stacking_changed\":%d,\"name_changed\":%d,\"state_changed\":%d,"
                               "\"geometry_changed\":%d,\"icon_changed\":%d,\"action_errors\":%d},",
                          counts.opened, counts.closed, counts.active_changed, counts.stacking_changed,
                          counts.name_changed, counts.state_changed, counts.geometry_changed,
                          counts.icon_changed, counts.action_errors);
  g_string_append (out, "\"active\":");
  json_string (out, window_name (xfw_screen_get_active_window (xscreen)));

  g_string_append (out, ",\"stacked\":[");
  first = TRUE;
  for (l = xfw_screen_get_windows_stacked (xscreen); l != NULL; l = l->next, first = FALSE)
    {
      if (!first)
        g_string_append_c (out, ',');
      json_string (out, window_name (l->data));
    }

  g_string_append (out, "],\"seats\":[");
  first = TRUE;
  for (l = xfw_screen_get_seats (xscreen); l != NULL; l = l->next, first = FALSE)
    {
      if (!first)
        g_string_append_c (out, ',');
      json_string (out, xfw_seat_get_name (l->data));
    }

  g_string_append (out, "],\"monitors\":[");
  first = TRUE;
  for (l = xfw_screen_get_monitors (xscreen); l != NULL; l = l->next, first = FALSE)
    {
      GdkRectangle geometry;

      xfw_monitor_get_logical_geometry (l->data, &geometry);
      if (!first)
        g_string_append_c (out, ',');
      g_string_append (out, "{\"connector\":");
      json_string (out, xfw_monitor_get_connector (l->data));
      g_string_append (out, ",\"description\":");
      json_string (out, xfw_monitor_get_description (l->data));
      GdkMonitor *gdk_monitor = xfw_monitor_get_gdk_monitor (l->data);
      GdkRectangle gdk_geometry = { 0, 0, 0, 0 };

      if (gdk_monitor != NULL)
        gdk_monitor_get_geometry (gdk_monitor, &gdk_geometry);
      g_string_append_printf (out, ",\"primary\":%s,\"width\":%d,\"height\":%d,\"gdk\":%s,"
                                   "\"gdk_width\":%d,\"gdk_height\":%d,\"screen_width\":%d,\"screen_height\":%d}",
                              xfw_monitor_is_primary (l->data) ? "true" : "false",
                              geometry.width, geometry.height,
                              gdk_monitor != NULL ? "true" : "false",
                              gdk_geometry.width, gdk_geometry.height,
                              gdk_screen_get_width (gdk_screen_get_default ()),
                              gdk_screen_get_height (gdk_screen_get_default ()));
    }

  {
    XfwWorkspaceManager *manager = xfw_screen_get_workspace_manager (xscreen);
    GList *workspaces = manager != NULL ? xfw_workspace_manager_list_workspaces (manager) : NULL;
    g_string_append_printf (out, "],\"workspaces\":%u,\"windows\":[", g_list_length (workspaces));
  }

  first = TRUE;
  for (l = xfw_screen_get_windows (xscreen); l != NULL; l = l->next, first = FALSE)
    {
      XfwWindow *window = l->data;
      XfwApplication *app = xfw_window_get_application (window);
      XfwApplicationInstance *instance = xfw_application_get_instance (app, window);
      const gchar *const *class_ids = xfw_window_get_class_ids (window);
      GdkRectangle *geometry = xfw_window_get_geometry (window);
      XfwWorkspace *workspace = xfw_window_get_workspace (window);

      if (!first)
        g_string_append_c (out, ',');
      g_string_append (out, "{\"name\":");
      json_string (out, window_name (window));
      g_string_append (out, ",\"class_ids\":[");
      for (int i = 0; class_ids != NULL && class_ids[i] != NULL; i++)
        {
          if (i > 0)
            g_string_append_c (out, ',');
          json_string (out, class_ids[i]);
        }
      g_string_append (out, "],\"app\":");
      json_string (out, xfw_application_get_name (app));
      g_string_append (out, ",\"app_class\":");
      json_string (out, xfw_application_get_class_id (app));
      g_string_append_printf (out, ",\"app_windows\":%u,\"app_instances\":%u,\"instance_pid\":%d,"
                                   "\"instance_windows\":%u,\"state\":%u,\"caps\":%u,\"type\":%d,"
                                   "\"x\":%d,\"y\":%d,\"w\":%d,\"h\":%d,\"icon_fallback\":%s,"
                                   "\"monitors\":%u,\"on_workspace\":%s}",
                              g_list_length (xfw_application_get_windows (app)),
                              g_list_length (xfw_application_get_instances (app)),
                              instance != NULL ? xfw_application_instance_get_pid (instance) : -1,
                              instance != NULL ? g_list_length (xfw_application_instance_get_windows (instance)) : 0,
                              xfw_window_get_state (window), xfw_window_get_capabilities (window),
                              xfw_window_get_window_type (window),
                              geometry->x, geometry->y, geometry->width, geometry->height,
                              xfw_window_icon_is_fallback (window) ? "true" : "false",
                              g_list_length (xfw_window_get_monitors (window)),
                              workspace != NULL && xfw_window_is_on_workspace (window, workspace) ? "true" : "false");
    }

  g_string_append (out, "],\"rows\":[");
  first = TRUE;
  for (l = gtk_container_get_children (GTK_CONTAINER (rows_box)); l != NULL; l = l->next)
    {
      GHashTableIter iter;
      gpointer key, value;

      g_hash_table_iter_init (&iter, rows);
      while (g_hash_table_iter_next (&iter, &key, &value))
        {
          Row *row = value;

          if (row->box != l->data)
            continue;
          if (!first)
            g_string_append_c (out, ',');
          first = FALSE;
          g_string_append (out, "{\"name\":");
          json_string (out, window_name (row->window));
          g_string_append_c (out, ',');
          json_center (out, "activate", row->activate);
          g_string_append_c (out, ',');
          json_center (out, "minimize", row->minimize);
          g_string_append_c (out, ',');
          json_center (out, "maximize", row->maximize);
          g_string_append_c (out, ',');
          json_center (out, "move", row->move);
          g_string_append_c (out, ',');
          json_center (out, "close", row->close);
          g_string_append_c (out, '}');
        }
    }

  g_string_append (out, "],\"buttons\":{");
  json_center (out, "new", new_button);
  g_string_append_c (out, ',');
  json_center (out, "rename", rename_button);
  g_string_append_c (out, ',');
  json_center (out, "desktop", desktop_button);

  /* what the managed GTK windows report about themselves */
  g_string_append (out, "},\"gtk\":[");
  for (int i = 0; i < N_DEMO; i++)
    {
      GtkWidget *widget = demo[i].window;
      GdkWindow *gdk_window = widget != NULL ? gtk_widget_get_window (widget) : NULL;
      int x = 0, y = 0;

      if (widget != NULL)
        gtk_window_get_position (GTK_WINDOW (widget), &x, &y);
      if (i > 0)
        g_string_append_c (out, ',');
      g_string_append (out, "{\"label\":");
      json_string (out, demo[i].label);
      g_string_append_printf (out, ",\"exists\":%s,\"destroyed\":%s,\"delete_events\":%d,\"maximized\":%s,"
                                   "\"iconified\":%s,\"x\":%d,\"y\":%d,\"w\":%d,\"h\":%d}",
                              widget != NULL ? "true" : "false",
                              demo[i].destroyed ? "true" : "false", demo[i].delete_events,
                              widget != NULL && gtk_window_is_maximized (GTK_WINDOW (widget)) ? "true" : "false",
                              gdk_window != NULL && (gdk_window_get_state (gdk_window) & GDK_WINDOW_STATE_ICONIFIED) ? "true" : "false",
                              x, y,
                              widget != NULL ? gtk_widget_get_allocated_width (widget) : 0,
                              widget != NULL ? gtk_widget_get_allocated_height (widget) : 0);
    }

  g_string_append (out, "],\"log\":[");
  for (guint i = event_log->len > 60 ? event_log->len - 60 : 0; i < event_log->len; i++)
    {
      if (i > 0 && out->str[out->len - 1] != '[')
        g_string_append_c (out, ',');
      json_string (out, g_ptr_array_index (event_log, i));
    }
  g_string_append (out, "]}");
  return out->str;
}

/* ---- startup ---- */

static void
on_screen_size_changed (GdkScreen *screen, gpointer data)
{
  say ("GdkScreen size-changed %dx%d", gdk_screen_get_width (screen), gdk_screen_get_height (screen));
}

static void
tasklist_new (void)
{
  GtkWidget *box, *tools;

  tasklist = gtk_window_new (GTK_WINDOW_TOPLEVEL);
  gtk_window_set_title (GTK_WINDOW (tasklist), "xfw tasklist");
  gtk_window_set_skip_taskbar_hint (GTK_WINDOW (tasklist), TRUE);
  /* a panel: "show desktop" leaves it alone */
  gtk_window_set_type_hint (GTK_WINDOW (tasklist), GDK_WINDOW_TYPE_HINT_DOCK);
  gtk_window_set_default_size (GTK_WINDOW (tasklist), 460, 260);
  gtk_window_move (GTK_WINDOW (tasklist), 420, 10);

  box = gtk_box_new (GTK_ORIENTATION_VERTICAL, 6);
  gtk_container_set_border_width (GTK_CONTAINER (box), 8);
  tools = gtk_box_new (GTK_ORIENTATION_HORIZONTAL, 4);
  new_button = gtk_button_new_with_label ("new window");
  rename_button = gtk_button_new_with_label ("rename Alpha");
  desktop_button = gtk_button_new_with_label ("show desktop");
  g_signal_connect (new_button, "clicked", G_CALLBACK (on_new_window), NULL);
  g_signal_connect (rename_button, "clicked", G_CALLBACK (on_rename), NULL);
  g_signal_connect (desktop_button, "clicked", G_CALLBACK (on_show_desktop), NULL);
  gtk_box_pack_start (GTK_BOX (tools), new_button, FALSE, FALSE, 0);
  gtk_box_pack_start (GTK_BOX (tools), rename_button, FALSE, FALSE, 0);
  gtk_box_pack_start (GTK_BOX (tools), desktop_button, FALSE, FALSE, 0);
  gtk_box_pack_start (GTK_BOX (box), tools, FALSE, FALSE, 0);
  rows_box = gtk_box_new (GTK_ORIENTATION_VERTICAL, 4);
  gtk_box_pack_start (GTK_BOX (box), rows_box, FALSE, FALSE, 0);
  gtk_container_add (GTK_CONTAINER (tasklist), box);
  g_signal_connect (tasklist, "destroy", G_CALLBACK (gtk_main_quit), NULL);
  gtk_widget_show_all (tasklist);
}

int
main (int argc, char **argv)
{
  g_set_prgname ("xfw-broadway-demo");
  gdk_set_program_class ("Xfw-broadway-demo");
  if (!gtk_init_check (&argc, &argv))
    {
      say ("FAIL gtk_init_check");
      return 1;
    }
  snapshot = g_string_sized_new (8192);
  event_log = g_ptr_array_new_with_free_func (g_free);
  rows = g_hash_table_new (NULL, NULL);

  g_signal_connect (gdk_screen_get_default (), "size-changed", G_CALLBACK (on_screen_size_changed), NULL);
  demo_window_new (&demo[ALPHA], NULL, 20, 20, 0xd03030ff);
  demo_window_new (&demo[BETA], NULL, 60, 120, 0);
  demo_window_new (&demo[GAMMA], NULL, 100, 220, 0x3050d0ff);
  tasklist_new ();

  xscreen = xfw_screen_get_default ();
  if (xscreen == NULL)
    {
      say ("FAIL xfw_screen_get_default");
      return 1;
    }
  g_signal_connect (xscreen, "window-opened", G_CALLBACK (on_window_opened), NULL);
  g_signal_connect (xscreen, "window-closed", G_CALLBACK (on_window_closed), NULL);
  g_signal_connect (xscreen, "active-window-changed", G_CALLBACK (on_active_window_changed), NULL);
  g_signal_connect (xscreen, "window-stacking-changed", G_CALLBACK (on_stacking_changed), NULL);
  /* windows that existed before the signals were connected */
  for (GList *l = xfw_screen_get_windows (xscreen); l != NULL; l = l->next)
    row_add (l->data);

  say ("ready windowing=%d windows=%u display=%s", xfw_windowing_get (),
       g_list_length (xfw_screen_get_windows (xscreen)), gdk_display_get_name (gdk_display_get_default ()));
  gtk_main ();
  return 0;
}
