// Link check for the staged GTK 3.24.53 Broadway pkg-config files.
// Linking through `pkg-config --static gtk+-3.0` with undefined symbols as
// errors proves the .pc files name the real archives and dependencies.
// This does not open a display; see build-xfce-deps.sh.
#include <gtk/gtk.h>
#include <stdio.h>

int main(void) {
	const gchar *mismatch = gtk_check_version(3, 24, 0);
	GType window = gtk_window_get_type();
	GType menu = gtk_menu_get_type();
	const gboolean valid = mismatch == NULL
		&& g_type_is_a(window, GTK_TYPE_WIDGET)
		&& g_type_is_a(menu, GTK_TYPE_MENU_SHELL);
	printf("%s gtk %u.%u.%u types=%s,%s\n",
		valid ? "PASS" : "FAIL",
		gtk_get_major_version(), gtk_get_minor_version(), gtk_get_micro_version(),
		g_type_name(window), g_type_name(menu));
	return valid ? 0 : 1;
}
