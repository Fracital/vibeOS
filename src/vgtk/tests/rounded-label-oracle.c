/* Standalone GTK draw of the exact upstream process-window.c legend label.
 * The surrounding backdrop is the measured Adwaita window color. */
#include <gtk/gtk.h>
#include <cairo.h>
#include <stdio.h>
static const char *classes[]={"a","b","c"};
static GtkWidget *labels[3];
static const char *out;
static gboolean draw(gpointer data) {
  for(int d=1;d<=2;d++)for(int i=0;i<3;i++){
    GtkAllocation alloc;
    gtk_widget_get_allocation(labels[i],&alloc);
    printf("scale=%d class=%s alloc=%d,%d %dx%d\n",d,classes[i],alloc.x,alloc.y,alloc.width,alloc.height);
    if(alloc.width!=16||alloc.height!=17){gtk_main_quit();return G_SOURCE_REMOVE;}
    cairo_surface_t *s=cairo_image_surface_create(CAIRO_FORMAT_ARGB32,16*d,17*d);
    cairo_surface_set_device_scale(s,d,d);
    cairo_t *cr=cairo_create(s);
    cairo_set_source_rgb(cr,246.0/255,245.0/255,244.0/255);cairo_paint(cr);
    gtk_widget_draw(labels[i],cr);
    cairo_destroy(cr);cairo_surface_flush(s);
    char *p=g_strdup_printf("%s/native-label-%s-%dx.png",out,classes[i],d);
    if(cairo_surface_write_to_png(s,p)!=CAIRO_STATUS_SUCCESS)g_error("write failed");
    g_free(p);cairo_surface_destroy(s);
  }
  gtk_main_quit();return G_SOURCE_REMOVE;
}
int main(int argc,char **argv){
 gtk_init(&argc,&argv);if(argc!=2)return 2;out=argv[1];
 g_object_set(gtk_settings_get_default(),"gtk-theme-name","Adwaita","gtk-font-name","Sans 10",NULL);
 GtkCssProvider *provider=gtk_css_provider_new();
 gtk_css_provider_load_from_data(provider,".a,.b,.c{border-radius:50%}.a{background-color:#aed581}.b{background-color:#fff176}.c{background-color:#e57373}",-1,NULL);
 gtk_style_context_add_provider_for_screen(gdk_screen_get_default(),GTK_STYLE_PROVIDER(provider),GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
 g_object_unref(provider);
 GtkWidget *w=gtk_window_new(GTK_WINDOW_TOPLEVEL),*box=gtk_box_new(GTK_ORIENTATION_HORIZONTAL,0);
 gtk_container_add(GTK_CONTAINER(w),box);gtk_window_set_default_size(GTK_WINDOW(w),48,17);
 for(int i=0;i<3;i++){
  labels[i]=gtk_label_new(NULL);gtk_widget_set_size_request(labels[i],16,16);
  gtk_style_context_add_class(gtk_widget_get_style_context(labels[i]),classes[i]);gtk_box_pack_start(GTK_BOX(box),labels[i],FALSE,FALSE,0);
 }
 gtk_widget_show_all(w);g_timeout_add(300,draw,NULL);gtk_main();return 0;
}
