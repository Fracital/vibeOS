/* Independent direct-Cairo reference for the generic path bridge.
 * Linked only by the test harness, never into the production module.
 */
#include <cairo.h>
#include <emscripten/emscripten.h>
#include <string.h>

EMSCRIPTEN_KEEPALIVE int
vgtk_test_cairo_path(double scale, unsigned char *out)
{
  const int width = 83, height = 47;
  int pw = (int)(width * scale), ph = (int)(height * scale);
  cairo_surface_t *dest = cairo_image_surface_create(CAIRO_FORMAT_ARGB32, pw, ph);
  cairo_surface_set_device_scale(dest, scale, scale);
  cairo_t *cr = cairo_create(dest);
  cairo_set_source_rgb(cr, .91, .89, .87);
  cairo_paint(cr);
  cairo_rectangle(cr, .25, .5, 82.5, 46);
  cairo_set_source_rgba(cr, .25, .67, .13, .3);
  cairo_fill_preserve(cr);
  cairo_set_source_rgb(cr, .12, .17, .21);
  cairo_set_line_width(cr, .75);
  cairo_stroke(cr);
  cairo_save(cr);
  cairo_set_line_width(cr, 1);
  const double dash[] = {1.5};
  cairo_set_dash(cr, dash, 1, .25);
  cairo_set_source_rgba(cr, 0, 0, 0, .3);
  cairo_move_to(cr, 1.5, 12.5);
  cairo_line_to(cr, 81.5, 12.5);
  cairo_stroke(cr);
  cairo_restore(cr);

  /* Source has its own logical device scale (1x). */
  cairo_surface_t *src = cairo_image_surface_create(CAIRO_FORMAT_ARGB32, 39, 28);
  cairo_t *sc = cairo_create(src);
  cairo_set_line_cap(sc, CAIRO_LINE_CAP_ROUND);
  cairo_set_line_join(sc, CAIRO_LINE_JOIN_ROUND);
  cairo_set_antialias(sc, CAIRO_ANTIALIAS_DEFAULT);
  cairo_set_line_width(sc, .85);
  cairo_move_to(sc, 2, 25);
  cairo_translate(sc, 3.5, -.25);
  cairo_line_to(sc, 8.25, 4);
  cairo_curve_to(sc, 10, 1, 16.5, 20, 21, 7);
  cairo_line_to(sc, 30, 25);
  cairo_set_source_rgba(sc, .9, .25, .43, .3);
  cairo_fill_preserve(sc);
  cairo_set_source_rgba(sc, .9, .25, .43, .8);
  cairo_stroke(sc);
  cairo_new_path(sc);
  cairo_arc(sc, 16, 14, 5.5, 0, 6.283185307179586);
  cairo_close_path(sc);
  cairo_set_source_rgba(sc, .12, .65, .93, .7);
  cairo_stroke_preserve(sc);
  cairo_fill(sc);
  cairo_destroy(sc);

  cairo_save(cr);
  cairo_rectangle(cr, 4, 2, 70, 40);
  cairo_clip(cr);
  cairo_set_source_surface(cr, src, 17.25, 8.5);
  cairo_surface_destroy(src);
  cairo_paint(cr);
  cairo_restore(cr);
  cairo_surface_flush(dest);
  int ok = cairo_status(cr) == CAIRO_STATUS_SUCCESS &&
           cairo_surface_status(dest) == CAIRO_STATUS_SUCCESS;
  if (ok) {
    const unsigned char *pixels = cairo_image_surface_get_data(dest);
    int stride = cairo_image_surface_get_stride(dest);
    for (int y = 0; y < ph; ++y)
      memcpy(out + y * pw * 4, pixels + y * stride, pw * 4);
  }
  cairo_destroy(cr);
  cairo_surface_destroy(dest);
  return ok;
}
