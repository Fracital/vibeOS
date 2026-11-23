// Real upstream garcon-gtk3-1 4.21.0 wasm32 smoke for Node. Node has no
// display, so this links GarconGtkMenu (with libxfce4ui-2, garcon-1 and the
// staged GTK 3.24.53 Broadway archives, undefined symbols fatal), runs its
// class_init and checks the properties that xfce4-panel's applications menu
// plugin sets. Building a menu on screen needs a Broadway display and is
// left to a browser smoke.
#include <garcon-gtk/garcon-gtk.h>
#include <stdio.h>

static const char *const properties[] = {
	"menu", "show-generic-names", "show-menu-icons", "show-tooltips",
	"show-desktop-actions", "right-click-edits",
};

int
main (void)
{
	GType type = garcon_gtk_menu_get_type ();
	GObjectClass *klass = g_type_class_ref (type);
	GParamSpec *menu = g_object_class_find_property (klass, "menu");
	guint found = 0;
	gboolean ok;

	for (guint i = 0; i < G_N_ELEMENTS (properties); i++)
		if (g_object_class_find_property (klass, properties[i]) != NULL)
			found++;
	ok = g_type_is_a (type, GTK_TYPE_MENU)
		&& found == G_N_ELEMENTS (properties)
		&& menu != NULL && g_type_is_a (menu->value_type, GARCON_TYPE_MENU)
		&& garcon_check_version (4, 21, 0) == NULL;
	printf ("%s garcon-gtk3-1 type=%s parent=%s properties=%u/%u menu-property=%s\n",
		ok ? "PASS" : "FAIL", g_type_name (type), g_type_name (g_type_parent (type)),
		found, (guint) G_N_ELEMENTS (properties),
		menu != NULL ? g_type_name (menu->value_type) : "(none)");
	g_type_class_unref (klass);
	return ok ? 0 : 1;
}
