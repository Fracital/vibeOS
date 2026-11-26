/* Oracle only: exercise the pinned guest Cairo and pixman public APIs. */
#include <cairo.h>
#include <pixman.h>
#include <emscripten/emscripten.h>
#include <stdint.h>

EMSCRIPTEN_KEEPALIVE int
vgtk_test_combine32(int op, int mode, uint32_t *dest, uint32_t *src,
                    uint32_t *mask, int count)
{
  pixman_image_t *d = pixman_image_create_bits(PIXMAN_a8r8g8b8, count, 1, dest, count * 4);
  pixman_image_t *s = pixman_image_create_bits(PIXMAN_a8r8g8b8, count, 1, src, count * 4);
  pixman_image_t *m = mode ? pixman_image_create_bits(PIXMAN_a8r8g8b8, count, 1, mask, count * 4) : NULL;
  if (!d || !s || (mode && !m)) {
    if (d) pixman_image_unref(d);
    if (s) pixman_image_unref(s);
    if (m) pixman_image_unref(m);
    return 0;
  }
  if (mode == 2)
    pixman_image_set_component_alpha(m, 1);
  pixman_image_composite32((pixman_op_t)op, s, m, d, 0, 0, 0, 0, 0, 0, count, 1);
  pixman_image_unref(d);
  pixman_image_unref(s);
  if (m) pixman_image_unref(m);
  return 1;
}

EMSCRIPTEN_KEEPALIVE uint32_t
vgtk_test_bilinear(uint32_t tl, uint32_t tr, uint32_t bl, uint32_t br,
                    int dx, int dy)
{
  uint32_t source[] = {tl, tr, bl, br}, out = 0;
  pixman_image_t *s = pixman_image_create_bits(PIXMAN_a8r8g8b8, 2, 2, source, 8);
  pixman_image_t *d = pixman_image_create_bits(PIXMAN_a8r8g8b8, 1, 1, &out, 4);
  pixman_transform_t transform;
  pixman_transform_init_translate(&transform, dx, dy);
  pixman_image_set_transform(s, &transform);
  pixman_image_set_filter(s, PIXMAN_FILTER_BILINEAR, NULL, 0);
  pixman_image_composite32(PIXMAN_OP_SRC, s, NULL, d, 0, 0, 0, 0, 0, 0, 1, 1);
  pixman_image_unref(s);
  pixman_image_unref(d);
  return out;
}

EMSCRIPTEN_KEEPALIVE int32_t
vgtk_test_fixed(double value)
{
  cairo_surface_t *s = cairo_image_surface_create(CAIRO_FORMAT_ARGB32, 1, 1);
  cairo_t *cr = cairo_create(s);
  cairo_move_to(cr, value, 0.0);
  cairo_line_to(cr, value, 1.0);
  cairo_path_t *path = cairo_copy_path(cr);
  int32_t result = (int32_t)(path->data[1].point.x * 256.0);
  cairo_path_destroy(path);
  cairo_destroy(cr);
  cairo_surface_destroy(s);
  return result;
}

EMSCRIPTEN_KEEPALIVE uint32_t
vgtk_test_solid(double r, double g, double b, double a)
{
  uint32_t pixel = 0;
  cairo_surface_t *s = cairo_image_surface_create_for_data(
    (unsigned char *)&pixel, CAIRO_FORMAT_ARGB32, 1, 1, 4);
  cairo_t *cr = cairo_create(s);
  cairo_set_source_rgba(cr, r, g, b, a);
  cairo_paint(cr);
  cairo_surface_flush(s);
  cairo_destroy(cr);
  cairo_surface_destroy(s);
  return pixel;
}
