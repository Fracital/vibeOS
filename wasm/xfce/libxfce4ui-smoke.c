// Real upstream libxfce4ui 4.21.9 and libxfce4kbd-private-3 wasm32 smoke
// for Node. Node has no display, so this exercises the parts of the API that
// work at GObject and GdkPixbuf level: the version checks, the pixbuf helpers
// that tasklists and launchers use for icons, and the xfwm4 shortcut feature
// table from libxfce4kbd-private. The widget and Broadway display paths are
// covered by the Chromium smoke (wasm/xfce/xfw-broadway/).
#include <libxfce4ui/libxfce4ui.h>
#include <libxfce4kbd-private/xfce-shortcuts-xfwm4.h>
#include <stdio.h>
#include <string.h>

static GdkPixbuf *
make_source (int width, int height)
{
	GdkPixbuf *pixbuf = gdk_pixbuf_new (GDK_COLORSPACE_RGB, TRUE, 8, width, height);

	gdk_pixbuf_fill (pixbuf, 0x3366ccff);
	return pixbuf;
}

int
main (void)
{
	const gchar *mismatch = libxfce4ui_check_version (4, 21, 0);
	const gchar *too_new = libxfce4ui_check_version (5, 0, 0);
	GdkPixbuf *source = make_source (64, 32);
	GdkPixbuf *scaled = xfce_gdk_pixbuf_scale_down (source, TRUE, 16, 16);
	GdkPixbuf *lucent = xfce_gdk_pixbuf_lucent (source, 50);
	const guchar *lucent_px = gdk_pixbuf_read_pixels (lucent);
	GList *features = xfce_shortcuts_xfwm4_get_feature_list ();
	const gchar *close_name = xfce_shortcuts_xfwm4_get_feature_name ("close_window_key");
	/* registered by the archive's GResource constructor, which the .pc keeps
	 * linked (xfce_dialog_show_error () and friends build from it) */
	GBytes *dialog_ui = g_resources_lookup_data ("/org/xfce/libxfce4ui/libxfce4ui-dialog-ui.ui",
						     G_RESOURCE_LOOKUP_FLAGS_NONE, NULL);
	gboolean ok;

	ok = mismatch == NULL
		&& too_new != NULL
		&& LIBXFCE4UI_CHECK_VERSION (4, 21, 9)
		&& gdk_pixbuf_get_width (scaled) == 16
		&& gdk_pixbuf_get_height (scaled) == 8
		&& lucent_px[3] == 127
		&& g_list_length (features) > 10
		&& close_name != NULL && strlen (close_name) > 0
		&& dialog_ui != NULL && g_bytes_get_size (dialog_ui) > 0;

	printf ("%s libxfce4ui %u.%u.%u scale=%dx%d lucent-alpha=%u xfwm4-features=%u close=\"%s\" too-new=\"%s\" dialog-ui=%" G_GSIZE_FORMAT "B\n",
		ok ? "PASS" : "FAIL",
		libxfce4ui_major_version, libxfce4ui_minor_version, libxfce4ui_micro_version,
		gdk_pixbuf_get_width (scaled), gdk_pixbuf_get_height (scaled),
		lucent_px[3], g_list_length (features),
		close_name != NULL ? close_name : "(null)",
		too_new != NULL ? too_new : "(null)",
		dialog_ui != NULL ? g_bytes_get_size (dialog_ui) : 0);

	if (dialog_ui != NULL)
		g_bytes_unref (dialog_ui);
	g_list_free (features);
	g_object_unref (lucent);
	g_object_unref (scaled);
	g_object_unref (source);
	return ok ? 0 : 1;
}
