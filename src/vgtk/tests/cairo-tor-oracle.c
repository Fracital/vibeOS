/* Oracle for polygon coverage on the pinned Cairo guest image backend. */
#include <cairo.h>
#include <emscripten/emscripten.h>
#include <stdint.h>
#include <string.h>

EMSCRIPTEN_KEEPALIVE int
vgtk_test_polygon(int width, int height, int rule, int aa,
                  const int32_t *points, int count, unsigned char *out)
{
  cairo_surface_t *s = cairo_image_surface_create(CAIRO_FORMAT_A8, width, height);
  cairo_t *cr = cairo_create(s);
  cairo_set_antialias(cr, (cairo_antialias_t)aa);
  cairo_set_fill_rule(cr, (cairo_fill_rule_t)rule);
  cairo_set_source_rgba(cr, 1.0, 1.0, 1.0, 1.0);
  for (int i = 0; i < count; i++) {
    const int32_t *p = points + i * 3;
    if (p[0] == 0)
      cairo_move_to(cr, p[1] / 256.0, p[2] / 256.0);
    else if (p[0] == 1)
      cairo_line_to(cr, p[1] / 256.0, p[2] / 256.0);
    else
      cairo_close_path(cr);
  }
  cairo_fill(cr);
  cairo_surface_flush(s);
  int ok = cairo_status(cr) == CAIRO_STATUS_SUCCESS &&
           cairo_surface_status(s) == CAIRO_STATUS_SUCCESS;
  if (ok) {
    const unsigned char *data = cairo_image_surface_get_data(s);
    int stride = cairo_image_surface_get_stride(s);
    for (int y = 0; y < height; y++)
      memcpy(out + y * width, data + y * stride, width);
  }
  cairo_destroy(cr);
  cairo_surface_destroy(s);
  return ok;
}
