// The GTK window icon list, with the same size selection as the Broadway
// toplevel protocol. Use GtkIconTheme itself, including inherited themes,
// icon caches and GdkPixbuf decoding. No visible helper window is created.
#include <gtk/gtk.h>
#include <stdio.h>
#include <string.h>
#include "../xfw-broadway/broadway-toplevel-protocol.h"

static gboolean
choose(GdkPixbuf *candidate, GdkPixbuf *best)
{
	int size = MAX(gdk_pixbuf_get_width(candidate), gdk_pixbuf_get_height(candidate));
	int old = best ? MAX(gdk_pixbuf_get_width(best), gdk_pixbuf_get_height(best)) : 0;
	return !best
		|| (size <= BROADWAY_TOPLEVEL_ICON_MAX && (old > BROADWAY_TOPLEVEL_ICON_MAX || size > old))
		|| (size > BROADWAY_TOPLEVEL_ICON_MAX && old > BROADWAY_TOPLEVEL_ICON_MAX && size < old);
}

int
main(int argc, char **argv)
{
	GdkPixbuf *best = NULL, *rgba;
	GtkIconTheme *theme;
	int *sizes, width, height;
	unsigned char header[8] = {0};
	if (argc != 3 || !argv[1][0] || !argv[2][0])
		return 2;
	// A private GtkIconTheme does not need a mapped GTK window, and uses
	// exactly the current native xsettings icon theme supplied by the session.
	theme = gtk_icon_theme_new();
	gtk_icon_theme_set_custom_theme(theme, argv[1]);
	if (g_path_is_absolute(argv[2]))
		best = gdk_pixbuf_new_from_file(argv[2], NULL);
	else {
		sizes = gtk_icon_theme_get_icon_sizes(theme, argv[2]);
		for (int i = 0; sizes && sizes[i]; ++i) {
			GdkPixbuf *candidate = gtk_icon_theme_load_icon(theme, argv[2], sizes[i] == -1 ? 48 : sizes[i], 0, NULL);
			if (!candidate)
				continue;
			if (choose(candidate, best)) {
				g_clear_object(&best);
				best = candidate;
			} else
				g_object_unref(candidate);
		}
		g_free(sizes);
	}
	g_object_unref(theme);
	if (!best)
		return 1;
	width = gdk_pixbuf_get_width(best);
	height = gdk_pixbuf_get_height(best);
	if (MAX(width, height) > BROADWAY_TOPLEVEL_ICON_MAX) {
		if (width >= height) {
			height = MAX(1, height * BROADWAY_TOPLEVEL_ICON_MAX / width);
			width = BROADWAY_TOPLEVEL_ICON_MAX;
		} else {
			width = MAX(1, width * BROADWAY_TOPLEVEL_ICON_MAX / height);
			height = BROADWAY_TOPLEVEL_ICON_MAX;
		}
		rgba = gdk_pixbuf_scale_simple(best, width, height, GDK_INTERP_BILINEAR);
		g_object_unref(best);
	} else
		rgba = best;
	if (!rgba)
		return 1;
	if (!gdk_pixbuf_get_has_alpha(rgba)) {
		GdkPixbuf *alpha = gdk_pixbuf_add_alpha(rgba, FALSE, 0, 0, 0);
		g_object_unref(rgba);
		rgba = alpha;
	}
	if (!rgba)
		return 1;
	// The same packed, unpremultiplied RGBA the real Broadway registry sends.
	header[0] = width;
	header[4] = height;
	if (fwrite(header, 1, sizeof header, stdout) != sizeof header)
		return 1;
	for (int y = 0; y < height; y++)
		if (fwrite(gdk_pixbuf_read_pixels(rgba) + y * gdk_pixbuf_get_rowstride(rgba),
		           1, width * 4, stdout) != (size_t) width * 4)
			return 1;
	g_object_unref(rgba);
	return fflush(stdout) == 0 ? 0 : 1;
}
