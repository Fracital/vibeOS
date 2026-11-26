#include <gtk/gtk.h>
#include <stdio.h>

static void dump(GtkWidget *w, gpointer data) {
  int depth=GPOINTER_TO_INT(data);
  GtkAllocation a;
  GtkRequisition mn,nat;
  GtkBorder margin,padding,border;
  GtkStyleContext *style=gtk_widget_get_style_context(w);
  gtk_widget_get_allocation(w,&a);
  gtk_widget_get_preferred_size(w,&mn,&nat);
  gtk_style_context_get_margin(style,gtk_widget_get_state_flags(w),&margin);
  gtk_style_context_get_padding(style,gtk_widget_get_state_flags(w),&padding);
  gtk_style_context_get_border(style,gtk_widget_get_state_flags(w),&border);
  printf("%*s%s %s alloc=%d,%d %dx%d min=%dx%d nat=%dx%d css-margin=%d,%d,%d,%d css-padding=%d,%d,%d,%d css-border=%d,%d,%d,%d\n",depth*2,"",G_OBJECT_TYPE_NAME(w),gtk_widget_get_name(w),a.x,a.y,a.width,a.height,mn.width,mn.height,nat.width,nat.height,margin.top,margin.right,margin.bottom,margin.left,padding.top,padding.right,padding.bottom,padding.left,border.top,border.right,border.bottom,border.left);
  if(GTK_IS_CONTAINER(w)) gtk_container_forall(GTK_CONTAINER(w),dump,GINT_TO_POINTER(depth+1));
}
static gboolean report(gpointer data) {
  dump(GTK_WIDGET(data),0);gtk_main_quit();return G_SOURCE_REMOVE;
}
int main(int argc,char **argv) {
  gtk_init(&argc,&argv);
  if(argc!=2)return 2;
  g_object_set(gtk_settings_get_default(),"gtk-theme-name","Adwaita","gtk-font-name","Sans 10",NULL);
  GError *err=NULL;
  GtkBuilder *b=gtk_builder_new();
  if(!gtk_builder_add_from_file(b,argv[1],&err)){fprintf(stderr,"%s\n",err->message);return 1;}
  GtkWidget *w=gtk_window_new(GTK_WINDOW_TOPLEVEL);
  GtkWidget *toolbar=GTK_WIDGET(gtk_builder_get_object(b,"filter-searchbar"));
  gtk_toolbar_set_style(GTK_TOOLBAR(toolbar),GTK_TOOLBAR_ICONS);
  g_object_ref(toolbar);
  gtk_container_remove(GTK_CONTAINER(gtk_widget_get_parent(toolbar)),toolbar);
  gtk_container_add(GTK_CONTAINER(w),toolbar);g_object_unref(toolbar);
  gtk_window_set_default_size(GTK_WINDOW(w),400,45);
  GtkWidget *entry=GTK_WIDGET(gtk_builder_get_object(b,"filter-entry"));
  gtk_widget_grab_focus(entry);
  gtk_widget_show_all(w);

  g_timeout_add(300,report,toolbar);
  gtk_main();
  return 0;
}
