/* Draw the upstream GtkSearchEntry in isolation, with the original
 * builder properties and GTK focused state. No reference pixels as input. */
#include <gtk/gtk.h>
#include <cairo.h>
#include <stdio.h>
static GtkWidget *entry,*window;
static const char *out;
static gboolean draw(gpointer data){
 GtkAllocation a;gtk_widget_get_allocation(entry,&a);
 printf("alloc=%d,%d %dx%d focus=%d flags=%u\n",a.x,a.y,a.width,a.height,gtk_widget_has_focus(entry),gtk_widget_get_state_flags(entry));
 if(a.width!=239||a.height!=34)g_error("allocation mismatch");
 if(!gtk_widget_has_focus(entry)||(gtk_widget_get_state_flags(entry)&GTK_STATE_FLAG_BACKDROP)||!(gtk_widget_get_state_flags(entry)&GTK_STATE_FLAG_FOCUSED))g_error("focused oracle unavailable");
 for(int d=1;d<=2;d++){
  cairo_surface_t *s=cairo_image_surface_create(CAIRO_FORMAT_ARGB32,239*d,34*d);
  cairo_surface_set_device_scale(s,d,d);cairo_t *cr=cairo_create(s);
  cairo_set_source_rgb(cr,246/255.,245/255.,244/255.);cairo_paint(cr);
  GtkStyleContext *ctx=gtk_widget_get_style_context(entry);gtk_render_background(ctx,cr,0,0,239,34);gtk_render_frame(ctx,cr,0,0,239,34);cairo_destroy(cr);cairo_surface_flush(s);
  char *p=g_strdup_printf("%s/native-search-%dx.png",out,d);
  if(cairo_surface_write_to_png(s,p)!=CAIRO_STATUS_SUCCESS)g_error("write failed");
  g_free(p);cairo_surface_destroy(s);
 }
 gtk_main_quit();return G_SOURCE_REMOVE;
}
int main(int argc,char **argv){
 gtk_init(&argc,&argv);if(argc!=2)return 2;out=argv[1];
 g_object_set(gtk_settings_get_default(),"gtk-theme-name","Adwaita","gtk-icon-theme-name","Tango","gtk-font-name","Sans 10","gtk-cursor-blink",FALSE,NULL);
 GtkWidget *w=window=gtk_window_new(GTK_WINDOW_TOPLEVEL);entry=gtk_search_entry_new();gtk_window_set_title(GTK_WINDOW(w),"Xtm focused search oracle");
 gtk_entry_set_icon_from_icon_name(GTK_ENTRY(entry),GTK_ENTRY_ICON_PRIMARY,"edit-find-symbolic");
 gtk_entry_set_icon_from_icon_name(GTK_ENTRY(entry),GTK_ENTRY_ICON_SECONDARY,"edit-clear");
 gtk_entry_set_icon_activatable(GTK_ENTRY(entry),GTK_ENTRY_ICON_PRIMARY,FALSE);
 gtk_entry_set_icon_sensitive(GTK_ENTRY(entry),GTK_ENTRY_ICON_PRIMARY,FALSE);
 gtk_window_set_default_size(GTK_WINDOW(w),239,34);gtk_container_add(GTK_CONTAINER(w),entry);
 gtk_widget_show_all(w);gtk_window_present(GTK_WINDOW(w));gtk_widget_grab_focus(entry);gdk_window_focus(gtk_widget_get_window(window),GDK_CURRENT_TIME);
 g_timeout_add(1000,draw,NULL);gtk_main();return 0;
}
