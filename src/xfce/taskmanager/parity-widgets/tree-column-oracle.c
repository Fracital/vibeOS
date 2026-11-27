/* Upstream taskmanager process-tree-view.c: same renderer padding,
 * ellipsize, expand, clickable, reorderable, resizable and suffix patch
 * bf457213. Compare identical rows with and without the required suffix.
 * GTK host requisition diagnostic only; not a frozen RGBA replacement. */
#include <gtk/gtk.h>
#include <stdio.h>
static const char *titles[]={"Task","PID","RSS","Group RSS","CPU","Group CPU"};
int main(int argc,char **argv){
 gtk_init(&argc,&argv);
 gboolean suffix=argc>1&&g_str_equal(argv[1],"suffix");
 GtkWidget *w=gtk_window_new(GTK_WINDOW_TOPLEVEL);
 gtk_window_set_default_size(GTK_WINDOW(w),400,400);
 GtkWidget *scroll=gtk_scrolled_window_new(NULL,NULL);
 GtkListStore *store=gtk_list_store_new(7,G_TYPE_STRING,G_TYPE_STRING,G_TYPE_STRING,G_TYPE_STRING,G_TYPE_STRING,G_TYPE_STRING,G_TYPE_STRING);
 GtkWidget *tree=gtk_tree_view_new_with_model(GTK_TREE_MODEL(store));
 gtk_container_add(GTK_CONTAINER(w),scroll);gtk_container_add(GTK_CONTAINER(scroll),tree);
 GtkTreeViewColumn *cols[6];
 for(int i=0;i<6;i++){
   cols[i]=gtk_tree_view_column_new();gtk_tree_view_column_set_title(cols[i],titles[i]);
   g_object_set(cols[i],"expand",i==0,"clickable",TRUE,"reorderable",TRUE,"resizable",TRUE,NULL);
   GtkCellRenderer *cell=gtk_cell_renderer_text_new();
   if(i==0)g_object_set(cell,"ellipsize",PANGO_ELLIPSIZE_END,NULL);
   else g_object_set(cell,"xalign",1.0,NULL);
   gtk_tree_view_column_pack_start(cols[i],cell,TRUE);
   gtk_tree_view_column_add_attribute(cols[i],cell,"text",i);
   if(i==0&&suffix){
     GtkCellRenderer *r=gtk_cell_renderer_text_new();g_object_set(r,"xpad",0,NULL);
     gtk_tree_view_column_pack_end(cols[i],r,FALSE);gtk_tree_view_column_add_attribute(cols[i],r,"text",6);
   }
   gtk_tree_view_append_column(GTK_TREE_VIEW(tree),cols[i]);
 }
 gtk_tree_view_column_set_sort_indicator(cols[0],TRUE);
 gtk_tree_view_column_set_sort_order(cols[0],GTK_SORT_ASCENDING);
 char buf[2048];
 while(fgets(buf,sizeof(buf),stdin)){
   g_strchomp(buf);gchar **r=g_strsplit(buf,"\t",7);
   if(g_strv_length(r)==7){GtkTreeIter it;gtk_list_store_append(store,&it);for(int i=0;i<7;i++)gtk_list_store_set(store,&it,i,r[i],-1);}
   g_strfreev(r);
 }
 gtk_widget_show_all(w);
 for(int i=0;i<100;i++){while(gtk_events_pending())gtk_main_iteration();g_usleep(10000);}
 gint mn=0,nt=0;gtk_widget_get_preferred_width(tree,&mn,&nt);
 printf("GTK=%u.%u.%u scale=%d suffix=%d viewport=%d tree_request=%d/%d columns=",gtk_get_major_version(),gtk_get_minor_version(),gtk_get_micro_version(),gtk_widget_get_scale_factor(tree),suffix,gtk_widget_get_allocated_width(scroll),mn,nt);
 int sum=0;for(int i=0;i<6;i++){int width=gtk_tree_view_column_get_width(cols[i]);sum+=width;printf("%s%d",i?",":"",width);}printf(" sum=%d\n",sum);
 gtk_widget_destroy(w);g_object_unref(store);
 return 0;
}
