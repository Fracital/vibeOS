/*
 * A real GTK 3 application for the vibeOS Broadway display. Every widget,
 * style, layout, timeout and event here goes through unmodified upstream
 * GTK, GDK and GLib, and main () ends in gtk_main () like any desktop
 * program. The test pages read the counters exported below (single module)
 * or the lines printed to stdout (one module per worker).
 *
 * usage: gtk-broadway-demo [--name NAME] [--title TITLE] [--x X] [--y Y]
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <gtk/gtk.h>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#else
#define EMSCRIPTEN_KEEPALIVE
#endif

static GtkWidget *window;
static GtkWidget *entry;
static GtkWidget *status;
static GtkWidget *clock_label;
static char *prefix;
static int clicks;
static int key_presses;
static int configures;
static int last_width;
static int last_height;
static int focus_ins;
static int destroyed;
static int ticks;
static gint64 started;

#define say(...) do { printf ("%s", prefix); printf (__VA_ARGS__); printf ("\n"); fflush (stdout); } while (0)

static void
on_clicked (GtkButton *button, gpointer data)
{
  char *text;

  clicks++;
  text = g_strdup_printf ("Clicked %d time%s", clicks, clicks == 1 ? "" : "s");
  gtk_label_set_text (GTK_LABEL (status), text);
  say ("clicked %d", clicks);
  g_free (text);
}

static void
on_changed (GtkEditable *editable, gpointer data)
{
  say ("entry \"%s\"", gtk_entry_get_text (GTK_ENTRY (entry)));
}

static gboolean
on_key_press (GtkWidget *widget, GdkEventKey *event, gpointer data)
{
  key_presses++;
  say ("key %s", gdk_keyval_name (event->keyval));
  return FALSE;
}

static gboolean
on_configure (GtkWidget *widget, GdkEventConfigure *event, gpointer data)
{
  configures++;
  if (event->width != last_width || event->height != last_height)
    say ("configure %dx%d", event->width, event->height);
  last_width = event->width;
  last_height = event->height;
  return FALSE;
}

static gboolean
on_focus_in (GtkWidget *widget, GdkEventFocus *event, gpointer data)
{
  focus_ins++;
  say ("focus-in %d", focus_ins);
  return FALSE;
}

static gboolean
on_focus_out (GtkWidget *widget, GdkEventFocus *event, gpointer data)
{
  say ("focus-out");
  return FALSE;
}

/* a GLib timeout: the main loop must sleep until it is due, then run it */
static gboolean
on_tick (gpointer data)
{
  char *text;

  ticks++;
  text = g_strdup_printf ("Uptime %d s", ticks);
  gtk_label_set_text (GTK_LABEL (clock_label), text);
  g_free (text);
  say ("tick %d at %" G_GINT64_FORMAT " ms", ticks, (g_get_monotonic_time () - started) / 1000);
  return G_SOURCE_CONTINUE;
}

static void
on_destroy (GtkWidget *widget, gpointer data)
{
  destroyed = 1;
  window = NULL;
  say ("destroyed");
  gtk_main_quit ();
}

EMSCRIPTEN_KEEPALIVE int vibeos_gtk_clicks (void) { return clicks; }
EMSCRIPTEN_KEEPALIVE int vibeos_gtk_key_presses (void) { return key_presses; }
EMSCRIPTEN_KEEPALIVE int vibeos_gtk_configures (void) { return configures; }
EMSCRIPTEN_KEEPALIVE int vibeos_gtk_width (void) { return last_width; }
EMSCRIPTEN_KEEPALIVE int vibeos_gtk_height (void) { return last_height; }
EMSCRIPTEN_KEEPALIVE int vibeos_gtk_focus_ins (void) { return focus_ins; }
EMSCRIPTEN_KEEPALIVE int vibeos_gtk_destroyed (void) { return destroyed; }
EMSCRIPTEN_KEEPALIVE int vibeos_gtk_ticks (void) { return ticks; }

EMSCRIPTEN_KEEPALIVE const char *
vibeos_gtk_entry_text (void)
{
  return entry != NULL && window != NULL ? gtk_entry_get_text (GTK_ENTRY (entry)) : "";
}

static const char *
option (int argc, char **argv, const char *name, const char *fallback)
{
  int i;

  for (i = 1; i + 1 < argc; i++)
    if (strcmp (argv[i], name) == 0)
      return argv[i + 1];
  return fallback;
}

/* Opt-in smoke fixture; normal demo geometry and behavior are unchanged. */
static void
cursor_probe_realize (GtkWidget *widget, gpointer data)
{
  gint scale = GPOINTER_TO_INT (data);
  cairo_surface_t *surface = cairo_image_surface_create (CAIRO_FORMAT_ARGB32,
                                                         16 * scale, 16 * scale);
  cairo_surface_set_device_scale (surface, scale, scale);
  cairo_t *cr = cairo_create (surface);
  cairo_set_source_rgb (cr, 1, 0, 0);
  cairo_paint (cr);
  cairo_destroy (cr);
  GdkCursor *cursor = gdk_cursor_new_from_surface (gtk_widget_get_display (widget),
                                                  surface, 3, 4);
  gdk_window_set_cursor (gtk_widget_get_window (widget), cursor);
  g_object_unref (cursor);
  cairo_surface_destroy (surface);
}

static void
add_cursor_probe (GtkWidget *box, gint scale)
{
  GtkWidget *link = gtk_link_button_new_with_label ("https://www.gtk.org/", "GTK cursor link");
  gtk_box_pack_start (GTK_BOX (box), link, FALSE, FALSE, 0);
  GtkWidget *paned = gtk_paned_new (GTK_ORIENTATION_HORIZONTAL);
  gtk_widget_set_size_request (paned, -1, 64);
  gtk_paned_pack1 (GTK_PANED (paned), gtk_label_new ("Left"), TRUE, FALSE);
  gtk_paned_pack2 (GTK_PANED (paned), gtk_label_new ("Right"), TRUE, FALSE);
  gtk_paned_set_position (GTK_PANED (paned), 164);
  gtk_box_pack_start (GTK_BOX (box), paned, FALSE, FALSE, 0);
  GtkWidget *area = gtk_event_box_new ();
  gtk_widget_set_size_request (area, -1, 40);
  gtk_container_add (GTK_CONTAINER (area), gtk_label_new ("Custom cursor"));
  g_signal_connect (area, "realize", G_CALLBACK (cursor_probe_realize), GINT_TO_POINTER (scale));
  gtk_box_pack_start (GTK_BOX (box), area, FALSE, FALSE, 0);
}

int
main (int argc, char **argv)
{
  GtkWidget *box, *button, *heading;
  const char *name;
  gboolean cursor_probe = !strcmp (option (argc, argv, "--cursor-probe", "no"), "yes");

  started = g_get_monotonic_time ();
  name = option (argc, argv, "--name", NULL);
  prefix = name != NULL ? g_strdup_printf ("vibeos-gtk[%s]: ", name) : g_strdup ("vibeos-gtk: ");

  /* defaults for running without a launcher; the environment wins */
  g_setenv ("GDK_BACKEND", "broadway", FALSE);
  g_setenv ("BROADWAY_DISPLAY", ":wasm", FALSE);
  g_setenv ("FONTCONFIG_FILE", "/etc/fonts/fonts.conf", FALSE);

  if (!gtk_init_check (&argc, &argv))
    {
      say ("FAIL gtk_init_check");
      return 1;
    }

  window = gtk_window_new (GTK_WINDOW_TOPLEVEL);
  gtk_window_set_title (GTK_WINDOW (window), option (argc, argv, "--title", "vibeOS GTK Broadway"));
  gtk_window_set_default_size (GTK_WINDOW (window), 360, cursor_probe ? 370 : 200);
  gtk_window_move (GTK_WINDOW (window), atoi (option (argc, argv, "--x", "40")),
                   atoi (option (argc, argv, "--y", "40")));

  box = gtk_box_new (GTK_ORIENTATION_VERTICAL, 8);
  gtk_container_set_border_width (GTK_CONTAINER (box), 12);
  gtk_container_add (GTK_CONTAINER (window), box);

  heading = gtk_label_new (NULL);
  gtk_label_set_markup (GTK_LABEL (heading), "<b>Upstream GTK 3.24.53 on wasm32</b>");
  gtk_box_pack_start (GTK_BOX (box), heading, FALSE, FALSE, 0);

  entry = gtk_entry_new ();
  gtk_entry_set_placeholder_text (GTK_ENTRY (entry), "Type here");
  gtk_box_pack_start (GTK_BOX (box), entry, FALSE, FALSE, 0);

  button = gtk_button_new_with_label ("Click me");
  gtk_box_pack_start (GTK_BOX (box), button, FALSE, FALSE, 0);

  status = gtk_label_new ("Not clicked yet");
  gtk_box_pack_start (GTK_BOX (box), status, FALSE, FALSE, 0);

  clock_label = gtk_label_new ("Uptime 0 s");
  gtk_box_pack_start (GTK_BOX (box), clock_label, FALSE, FALSE, 0);

  if (cursor_probe)
    add_cursor_probe (box, CLAMP (atoi (option (argc, argv, "--cursor-scale", "1")), 1, 2));

  g_signal_connect (button, "clicked", G_CALLBACK (on_clicked), NULL);
  g_signal_connect (entry, "changed", G_CALLBACK (on_changed), NULL);
  g_signal_connect (window, "key-press-event", G_CALLBACK (on_key_press), NULL);
  g_signal_connect (window, "configure-event", G_CALLBACK (on_configure), NULL);
  g_signal_connect (window, "focus-in-event", G_CALLBACK (on_focus_in), NULL);
  g_signal_connect (window, "focus-out-event", G_CALLBACK (on_focus_out), NULL);
  g_signal_connect (window, "destroy", G_CALLBACK (on_destroy), NULL);
  g_timeout_add_seconds (1, on_tick, NULL);

  gtk_widget_show_all (window);
  gtk_widget_grab_focus (entry);
  say ("ready %s", gdk_display_get_name (gdk_display_get_default ()));

  gtk_main ();

  say ("gtk_main returned");
  return 0;
}
