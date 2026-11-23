#include <cairo-gobject.h>
#include <glib-object.h>
#include <stdio.h>

int main(void) {
	GType surface_type = cairo_gobject_surface_get_type();
	const char *name = g_type_name(surface_type);
	if (surface_type == 0 || name == NULL) {
		fprintf(stderr, "FAIL cairo-gobject surface type registration\n");
		return 1;
	}
	cairo_surface_t *surface = cairo_image_surface_create(CAIRO_FORMAT_ARGB32, 3, 2);
	cairo_status_t status = cairo_surface_status(surface);
	if (status != CAIRO_STATUS_SUCCESS ||
	    cairo_image_surface_get_width(surface) != 3 ||
	    cairo_image_surface_get_height(surface) != 2) {
		fprintf(stderr, "FAIL cairo image surface allocation: status=%d\n", status);
		cairo_surface_destroy(surface);
		return 1;
	}
	printf("PASS cairo-gobject type=%s image=3x2 status=%d\n", name, status);
	cairo_surface_destroy(surface);
	return 0;
}
