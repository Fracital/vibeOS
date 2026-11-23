#include <fontconfig/fontconfig.h>
#include <pango/pangocairo.h>
#include <stdio.h>

int main(void)
{
  if (!FcInit())
    {
      fputs("FAIL fontconfig initialization\n", stderr);
      return 1;
    }
  puts("STAGE strict Pango Cairo FreeType font map");
  fflush(stdout);
  PangoFontMap *map = pango_cairo_font_map_new_for_font_type(CAIRO_FONT_TYPE_FT);
  if (map == NULL)
    {
      fputs("FAIL Pango FT font map creation\n", stderr);
      return 1;
    }
  PangoContext *context = pango_font_map_create_context(map);
  PangoLayout *layout = pango_layout_new(context);
  PangoFontDescription *description = pango_font_description_from_string("DejaVu Sans 12");
  pango_layout_set_font_description(layout, description);
  pango_layout_set_text(layout, "office", -1);
  int width = 0, height = 0;
  pango_layout_get_size(layout, &width, &height);
  int lines = pango_layout_get_line_count(layout);
  int unknown = pango_layout_get_unknown_glyphs_count(layout);
  int passed = lines == 1 && width > 0 && height > 0 && unknown == 0;
  printf("%s strict pango layout lines=%d width=%d height=%d unknown=%d\n",
         passed ? "PASS" : "FAIL", lines, width, height, unknown);
  pango_font_description_free(description);
  g_object_unref(layout);
  g_object_unref(context);
  g_object_unref(map);
  FcFini();
  return passed ? 0 : 1;
}
