/* Deterministic GTK 3 Broadway reference fixture. No clock, animation or app data. */
#include <gtk/gtk.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static GtkWidget *window, *button, *entry, *spin, *check, *label;
static const char *theme = "Arc";
static const char *font = "DejaVu Sans 10";

static void report_widget(const char *id, GtkWidget *widget)
{
  GtkAllocation a;
  gtk_widget_get_allocation(widget, &a);
  printf("VGTK_PIXEL widget %s %d %d %d %d\n", id, a.x, a.y, a.width, a.height);
}

static gboolean ready(gpointer unused)
{
  gchar *actual_theme = NULL, *actual_font = NULL;
  GtkSettings *settings = gtk_settings_get_default();
  g_object_get(settings, "gtk-theme-name", &actual_theme,
               "gtk-font-name", &actual_font, NULL);
  printf("VGTK_PIXEL settings %s|%s|%d\n", actual_theme, actual_font,
         gtk_widget_get_scale_factor(window));
  report_widget("window", window);
  report_widget("button", button);
  report_widget("entry", entry);
  report_widget("spin", spin);
  report_widget("check", check);
  report_widget("label", label);
  printf("VGTK_PIXEL ready\n");
  fflush(stdout);
  g_free(actual_theme);
  g_free(actual_font);
  return G_SOURCE_REMOVE;
}

int main(int argc, char **argv)
{
  GtkWidget *box;
  int i;
  for (i = 1; i + 1 < argc; i++) {
    if (strcmp(argv[i], "--theme") == 0) theme = argv[++i];
    else if (strcmp(argv[i], "--font") == 0) font = argv[++i];
  }
  if (!gtk_init_check(NULL, NULL)) return 1;
  g_object_set(gtk_settings_get_default(),
               "gtk-theme-name", theme,
               "gtk-font-name", font,
               "gtk-enable-animations", FALSE, NULL);
  window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
  gtk_window_set_title(GTK_WINDOW(window), "vgtk pixel reference");
  gtk_window_set_default_size(GTK_WINDOW(window), 320, 220);
  gtk_window_set_resizable(GTK_WINDOW(window), FALSE);
  gtk_window_move(GTK_WINDOW(window), 60, 60);
  box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 8);
  gtk_container_set_border_width(GTK_CONTAINER(box), 12);
  gtk_container_add(GTK_CONTAINER(window), box);
  label = gtk_label_new("Widget parity");
  button = gtk_button_new_with_label("Apply");
  entry = gtk_entry_new();
  gtk_entry_set_text(GTK_ENTRY(entry), "Sample");
  spin = gtk_spin_button_new_with_range(0, 10, 1);
  gtk_spin_button_set_value(GTK_SPIN_BUTTON(spin), 4);
  check = gtk_check_button_new_with_label("Enabled");
  gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(check), TRUE);
  gtk_widget_set_can_focus(button, FALSE);
  gtk_widget_set_can_focus(entry, FALSE);
  gtk_widget_set_can_focus(spin, FALSE);
  gtk_widget_set_can_focus(check, FALSE);
  gtk_box_pack_start(GTK_BOX(box), label, FALSE, FALSE, 0);
  gtk_box_pack_start(GTK_BOX(box), button, FALSE, FALSE, 0);
  gtk_box_pack_start(GTK_BOX(box), entry, FALSE, FALSE, 0);
  gtk_box_pack_start(GTK_BOX(box), spin, FALSE, FALSE, 0);
  gtk_box_pack_start(GTK_BOX(box), check, FALSE, FALSE, 0);
  g_signal_connect(window, "destroy", G_CALLBACK(gtk_main_quit), NULL);
  gtk_widget_show_all(window);
  g_timeout_add(500, ready, NULL);
  gtk_main();
  return 0;
}
