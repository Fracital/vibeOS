#include <pango/pangocairo.h>
#include <fontconfig/fontconfig.h>
#include <stdio.h>

int main(void) {
	if (!FcInit()) {
		fputs("FAIL Fontconfig XML initialization\n", stderr);
		return 1;
	}
	fputs("STAGE creating real Pango Cairo FreeType font map\n", stdout);
	fflush(stdout);
	PangoFontMap *map = pango_cairo_font_map_new_for_font_type(CAIRO_FONT_TYPE_FT);
	if (!map) {
		fputs("FAIL cairo freetype Pango font map unavailable\n", stderr);
		return 1;
	}
	PangoContext *context = pango_font_map_create_context(map);
	PangoLayout *layout = pango_layout_new(context);
	PangoFontDescription *font = pango_font_description_from_string("DejaVu Sans 12");
	pango_layout_set_font_description(layout, font);
	pango_layout_set_text(layout, "office", -1);
	pango_layout_set_width(layout, -1);
	int width = 0;
	int height = 0;
	pango_layout_get_size(layout, &width, &height);
	int count = pango_layout_get_line_count(layout);
	int unknown = pango_layout_get_unknown_glyphs_count(layout);
	int valid = count == 1 && width > 0 && height > 0 && unknown == 0;
	printf("%s pango layout text=office lines=%d width=%d height=%d unknown=%d\n",
		valid ? "PASS" : "FAIL", count, width, height, unknown);
	pango_font_description_free(font);
	g_object_unref(layout);
	g_object_unref(context);
	g_object_unref(map);
	FcFini();
	return valid ? 0 : 1;
}
