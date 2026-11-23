#include <gdk-pixbuf/gdk-pixbuf.h>
#include <stdio.h>

static int check(const char *filename, int width, int height) {
	GError *error = NULL;
	GdkPixbuf *pixbuf = gdk_pixbuf_new_from_file(filename, &error);
	if (pixbuf == NULL) {
		fprintf(stderr, "FAIL %s: %s\n", filename, error ? error->message : "unknown error");
		g_clear_error(&error);
		return 1;
	}
	int actual_width = gdk_pixbuf_get_width(pixbuf);
	int actual_height = gdk_pixbuf_get_height(pixbuf);
	int channels = gdk_pixbuf_get_n_channels(pixbuf);
	guchar *pixels = gdk_pixbuf_get_pixels(pixbuf);
	int valid = actual_width == width && actual_height == height && channels >= 3 && pixels != NULL;
	printf("%s %s %dx%d channels=%d first=%u\n", valid ? "PASS" : "FAIL", filename,
	       actual_width, actual_height, channels, pixels ? pixels[0] : 0);
	g_object_unref(pixbuf);
	return !valid;
}

int main(void) {
	int png = check("/fixture.png", 88, 31);
	int gif = check("/fixture.gif", 1, 1);
	return png || gif;
}
