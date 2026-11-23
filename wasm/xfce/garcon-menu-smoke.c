// Real upstream garcon 4.21.0 (garcon-1) menu parsing smoke for wasm32.
// The menu file, directory files and desktop entries are copied from
// upstream Xfce sources and embedded into the Emscripten filesystem at /xdg.
#include <garcon/garcon.h>
#include <stdio.h>
#include <string.h>

typedef struct {
	int menus;
	int items;
	int separators;
	gboolean settingsPanel;
	gboolean settingsSession;
	gboolean topAbout;
	gboolean topLogout;
} Tally;

static void dumpMenu(GarconMenu *menu, int depth, Tally *tally, gboolean inSettings) {
	GList *elements = garcon_menu_get_elements(menu);
	GList *l;

	for(l = elements; l != NULL; l = l->next) {
		if(GARCON_IS_MENU(l->data)) {
			GarconMenu *sub = GARCON_MENU(l->data);
			const gchar *name = garcon_menu_element_get_name(GARCON_MENU_ELEMENT(sub));
			tally->menus++;
			printf("%*smenu %s\n", depth * 2, "", name != NULL ? name : "(null)");
			dumpMenu(sub, depth + 1, tally, g_strcmp0(name, "Settings") == 0);
		} else if(GARCON_IS_MENU_SEPARATOR(l->data)) {
			tally->separators++;
			printf("%*s----\n", depth * 2, "");
		} else if(GARCON_IS_MENU_ITEM(l->data)) {
			GarconMenuItem *item = GARCON_MENU_ITEM(l->data);
			const gchar *id = garcon_menu_item_get_desktop_id(item);
			tally->items++;
			printf("%*sitem %s [%s] exec=%s\n", depth * 2, "",
				garcon_menu_item_get_name(item), id,
				garcon_menu_item_get_command(item));
			if(inSettings && g_strcmp0(id, "panel-preferences.desktop") == 0)tally->settingsPanel = TRUE;
			if(inSettings && g_strcmp0(id, "xfce4-session-settings.desktop") == 0)tally->settingsSession = TRUE;
			if(depth == 1 && g_strcmp0(id, "xfce4-about.desktop") == 0)tally->topAbout = TRUE;
			if(depth == 1 && g_strcmp0(id, "xfce4-session-logout.desktop") == 0)tally->topLogout = TRUE;
		}
	}
	g_list_free(elements);
}

int main(void) {
	GarconMenu *menu;
	GError *error = NULL;
	Tally tally = { 0 };
	gchar *path;
	gboolean valid;

	// Emscripten does not forward the host environment, so point the XDG
	// base directories at the embedded fixture before GLib caches them.
	g_setenv("XDG_CONFIG_DIRS", "/xdg/config", TRUE);
	g_setenv("XDG_DATA_DIRS", "/xdg/data", TRUE);
	g_setenv("XDG_CONFIG_HOME", "/xdg/home-config", TRUE);
	g_setenv("XDG_DATA_HOME", "/xdg/home-data", TRUE);
	g_unsetenv("XDG_MENU_PREFIX");
	garcon_set_environment("XFCE");

	menu = garcon_menu_new_applications();
	if(!garcon_menu_load(menu, NULL, &error)) {
		printf("FAIL garcon_menu_load: %s\n", error != NULL ? error->message : "unknown");
		return 1;
	}
	path = g_file_get_path(garcon_menu_get_file(menu));
	printf("menu file %s\n", path);
	printf("menu %s\n", garcon_menu_element_get_name(GARCON_MENU_ELEMENT(menu)));
	dumpMenu(menu, 1, &tally, FALSE);

	valid = g_strcmp0(garcon_menu_element_get_name(GARCON_MENU_ELEMENT(menu)), "Xfce") == 0
		&& g_strcmp0(path, "/xdg/config/menus/xfce-applications.menu") == 0
		&& tally.settingsPanel
		&& tally.settingsSession
		&& tally.topAbout
		&& tally.topLogout;
	printf("%s garcon %u.%u.%u menu=%s submenus=%d items=%d separators=%d\n",
		valid ? "PASS" : "FAIL",
		garcon_major_version, garcon_minor_version, garcon_micro_version,
		garcon_menu_element_get_name(GARCON_MENU_ELEMENT(menu)),
		tally.menus, tally.items, tally.separators);
	g_free(path);
	g_object_unref(menu);
	return valid ? 0 : 1;
}
