/* Pango/Cairo text bridge. Link the same guest archives as GTK, not host
 * Pango, and supply the guest Fontconfig tree through the module filesystem.
 * Cairo image buffers are native premultiplied ARGB32, not CSS text or PNGs.
 */
#include <cairo.h>
#include <emscripten/emscripten.h>
#include <fontconfig/fontconfig.h>
#include <pango/pangocairo.h>
#include <pango/pangofc-fontmap.h>
#include <stdint.h>
#include <string.h>

typedef struct {
  PangoLayout *layout;
  cairo_font_options_t *options;
} VgtkText;

EMSCRIPTEN_KEEPALIVE PangoFontMap *
vgtk_text_font_map(const char *config_path)
{
  FcConfig *config = FcConfigCreate();
  if (!config)
    return NULL;
  if (!FcConfigParseAndLoad(config, (const FcChar8 *) config_path, FcTrue) ||
      !FcConfigBuildFonts(config)) {
    FcConfigDestroy(config);
    return NULL;
  }
  PangoFontMap *map = pango_cairo_font_map_new_for_font_type(CAIRO_FONT_TYPE_FT);
  if (map)
    pango_fc_font_map_set_config(PANGO_FC_FONT_MAP(map), config);
  FcConfigDestroy(config);
  return map;
}

EMSCRIPTEN_KEEPALIVE void
vgtk_text_font_map_free(PangoFontMap *map)
{
  if (map)
    g_object_unref(map);
}

EMSCRIPTEN_KEEPALIVE VgtkText *
vgtk_text_new(PangoFontMap *map, const char *description, const char *language,
              int direction, double dpi, int antialias, int hint_style,
              int hint_metrics, int subpixel_order)
{
  if (!map || !description || dpi <= 0)
    return NULL;
  VgtkText *text = g_new0(VgtkText, 1);
  text->options = cairo_font_options_create();
  cairo_font_options_set_antialias(text->options, antialias);
  cairo_font_options_set_hint_style(text->options, hint_style);
  cairo_font_options_set_hint_metrics(text->options, hint_metrics);
  cairo_font_options_set_subpixel_order(text->options, subpixel_order);
  PangoContext *context = pango_font_map_create_context(map);
  pango_cairo_context_set_resolution(context, dpi);
  pango_cairo_context_set_font_options(context, text->options);
  pango_context_set_base_dir(context, direction);
  if (language && *language)
    pango_context_set_language(context, pango_language_from_string(language));
  text->layout = pango_layout_new(context);
  PangoFontDescription *font = pango_font_description_from_string(description);
  pango_layout_set_font_description(text->layout, font);
  pango_font_description_free(font);
  g_object_unref(context);
  return text;
}

EMSCRIPTEN_KEEPALIVE void
vgtk_text_free(VgtkText *text)
{
  if (!text)
    return;
  g_object_unref(text->layout);
  cairo_font_options_destroy(text->options);
  g_free(text);
}

static PangoFontMetrics *
vgtk_text_get_context_metrics(VgtkText *text)
{
  PangoContext *context = pango_layout_get_context(text->layout);
  return pango_context_get_metrics(
    context, pango_layout_get_font_description(text->layout),
    pango_context_get_language(context));
}

/* GtkCellRendererText and GtkEntry use these metrics from the same
 * PangoContext and font description as the layout, not an SFNT average
 * or a browser's width of the digit zero. Values are Pango units. */
EMSCRIPTEN_KEEPALIVE int
vgtk_text_font_metrics(VgtkText *text, int32_t *out)
{
  if (!text || !out)
    return 0;
  PangoFontMetrics *metrics = vgtk_text_get_context_metrics(text);
  if (!metrics)
    return 0;
  out[0] = pango_font_metrics_get_approximate_char_width(metrics);
  out[1] = pango_font_metrics_get_approximate_digit_width(metrics);
  pango_font_metrics_unref(metrics);
  return 1;
}

/* Context vertical metrics are raw Pango units, not layout extents.
 * In particular height is the font's recommended line spacing; do not
 * replace it with ascent + descent (the values can differ).
 */
EMSCRIPTEN_KEEPALIVE int
vgtk_text_context_metrics(VgtkText *text, int32_t *out)
{
  if (!text || !out)
    return 0;
  PangoFontMetrics *metrics = vgtk_text_get_context_metrics(text);
  if (!metrics)
    return 0;
  out[0] = pango_font_metrics_get_ascent(metrics);
  out[1] = pango_font_metrics_get_descent(metrics);
  out[2] = pango_font_metrics_get_height(metrics);
  pango_font_metrics_unref(metrics);
  return 1;
}

/* Both public entry points configure the identical layout for subsequent
 * drawing. Width and height are Pango units (-1 for unconstrained).
 */
static int
vgtk_text_measure(VgtkText *text, const char *value, int markup, int width,
                  int height, int wrap, int ellipsize, int single_paragraph,
                  int alignment, int32_t *out, gboolean raw_units)
{
  if (!text || !value || !out)
    return 0;
  PangoLayout *layout = text->layout;
  pango_layout_set_attributes(layout, NULL);
  if (markup) {
    PangoAttrList *attrs = NULL;
    char *plain = NULL;
    GError *error = NULL;
    if (!pango_parse_markup(value, -1, 0, &attrs, &plain, NULL, &error)) {
      g_clear_error(&error);
      return 0;
    }
    pango_layout_set_text(layout, plain, -1);
    pango_layout_set_attributes(layout, attrs);
    pango_attr_list_unref(attrs);
    g_free(plain);
  } else {
    pango_layout_set_text(layout, value, -1);
  }
  pango_layout_set_width(layout, width);
  pango_layout_set_height(layout, height);
  pango_layout_set_wrap(layout, wrap);
  pango_layout_set_ellipsize(layout, ellipsize);
  pango_layout_set_single_paragraph_mode(layout, single_paragraph);
  pango_layout_set_alignment(layout, alignment);
  PangoRectangle ink, logical;
  if (raw_units)
    pango_layout_get_extents(layout, &ink, &logical);
  else
    pango_layout_get_pixel_extents(layout, &ink, &logical);
  out[0] = ink.x; out[1] = ink.y;
  out[2] = ink.width; out[3] = ink.height;
  out[4] = logical.x; out[5] = logical.y;
  out[6] = logical.width; out[7] = logical.height;
  int baseline = pango_layout_get_baseline(layout);
  out[8] = raw_units ? baseline : PANGO_PIXELS(baseline);
  out[9] = pango_layout_get_unknown_glyphs_count(layout);
  return 1;
}

/* Preserve the existing pixel ABI; raw units use a separate export. */
EMSCRIPTEN_KEEPALIVE int
vgtk_text_layout(VgtkText *text, const char *value, int markup, int width,
                 int height, int wrap, int ellipsize, int single_paragraph,
                 int alignment, int32_t *out)
{
  return vgtk_text_measure(text, value, markup, width, height, wrap,
                           ellipsize, single_paragraph, alignment, out, FALSE);
}

EMSCRIPTEN_KEEPALIVE int
vgtk_text_layout_units(VgtkText *text, const char *value, int markup, int width,
                       int height, int wrap, int ellipsize, int single_paragraph,
                       int alignment, int32_t *out)
{
  return vgtk_text_measure(text, value, markup, width, height, wrap,
                           ellipsize, single_paragraph, alignment, out, TRUE);
}

/* Draw the current layout into caller-provided premultiplied pixels.
 * Dimensions/stride are physical pixels; origin is in logical coordinates.
 * Caller supplies the existing backdrop, allowing Cairo to do compositing
 * itself, including subpixel antialiasing, rather than browser blending.
 */
EMSCRIPTEN_KEEPALIVE int
vgtk_text_draw(VgtkText *text, unsigned char *pixels, int width, int height,
               int stride, double scale, double x, double y,
               double red, double green, double blue, double alpha)
{
  if (!text || !pixels || width <= 0 || height <= 0 || scale <= 0 ||
      stride < cairo_format_stride_for_width(CAIRO_FORMAT_ARGB32, width))
    return 0;
  cairo_surface_t *surface = cairo_image_surface_create_for_data(
      pixels, CAIRO_FORMAT_ARGB32, width, height, stride);
  cairo_surface_set_device_scale(surface, scale, scale);
  cairo_t *cr = cairo_create(surface);
  cairo_set_font_options(cr, text->options);
  cairo_set_source_rgba(cr, red, green, blue, alpha);
  cairo_move_to(cr, x, y);
  pango_cairo_show_layout(cr, text->layout);
  cairo_surface_flush(surface);
  int ok = cairo_status(cr) == CAIRO_STATUS_SUCCESS &&
           cairo_surface_status(surface) == CAIRO_STATUS_SUCCESS;
  cairo_destroy(cr);
  cairo_surface_destroy(surface);
  return ok;
}

/* Generic Cairo image drawing on the same guest Cairo/pixman as Pango.
 * The image owns a context, with Cairo's normal initial state and path
 * semantics. In particular fill_preserve does not close the stroked path.
 */
typedef struct {
  cairo_surface_t *surface;
  cairo_t *cr;
} VgtkImage;

EMSCRIPTEN_KEEPALIVE VgtkImage *
vgtk_cairo_image_new(int width, int height, double scale)
{
  if (width <= 0 || height <= 0 || scale <= 0)
    return NULL;
  cairo_surface_t *surface = cairo_image_surface_create(CAIRO_FORMAT_ARGB32,
                                                         width, height);
  if (cairo_surface_status(surface) != CAIRO_STATUS_SUCCESS) {
    cairo_surface_destroy(surface);
    return NULL;
  }
  cairo_surface_set_device_scale(surface, scale, scale);
  cairo_t *cr = cairo_create(surface);
  if (cairo_status(cr) != CAIRO_STATUS_SUCCESS) {
    cairo_destroy(cr);
    cairo_surface_destroy(surface);
    return NULL;
  }
  VgtkImage *image = g_new0(VgtkImage, 1);
  image->surface = surface;
  image->cr = cr;
  return image;
}

EMSCRIPTEN_KEEPALIVE void
vgtk_cairo_image_free(VgtkImage *image)
{
  if (!image)
    return;
  cairo_destroy(image->cr);
  cairo_surface_destroy(image->surface);
  g_free(image);
}

EMSCRIPTEN_KEEPALIVE unsigned char *
vgtk_cairo_image_pixels(VgtkImage *image)
{
  if (!image || cairo_status(image->cr) != CAIRO_STATUS_SUCCESS)
    return NULL;
  cairo_surface_flush(image->surface);
  if (cairo_surface_status(image->surface) != CAIRO_STATUS_SUCCESS)
    return NULL;
  return cairo_image_surface_get_data(image->surface);
}

EMSCRIPTEN_KEEPALIVE int
vgtk_cairo_image_stride(VgtkImage *image)
{
  return image ? cairo_image_surface_get_stride(image->surface) : 0;
}

/* Return success rather than allowing Cairo's sticky error state to go
 * unnoticed. The wrappers do not translate coordinates or emulate paths.
 */
#define VGTK_CAIRO0(name) \
  EMSCRIPTEN_KEEPALIVE int vgtk_cairo_##name(VgtkImage *image) { \
    cairo_##name(image->cr); \
    return cairo_status(image->cr) == CAIRO_STATUS_SUCCESS; \
  }
#define VGTK_CAIRO1(name, type) \
  EMSCRIPTEN_KEEPALIVE int vgtk_cairo_##name(VgtkImage *image, type a) { \
    cairo_##name(image->cr, a); \
    return cairo_status(image->cr) == CAIRO_STATUS_SUCCESS; \
  }
#define VGTK_CAIRO2(name) \
  EMSCRIPTEN_KEEPALIVE int vgtk_cairo_##name(VgtkImage *image, double a, double b) { \
    cairo_##name(image->cr, a, b); \
    return cairo_status(image->cr) == CAIRO_STATUS_SUCCESS; \
  }
#define VGTK_CAIRO4(name) \
  EMSCRIPTEN_KEEPALIVE int vgtk_cairo_##name(VgtkImage *image, double a, double b, double c, double d) { \
    cairo_##name(image->cr, a, b, c, d); \
    return cairo_status(image->cr) == CAIRO_STATUS_SUCCESS; \
  }

VGTK_CAIRO0(new_path)
VGTK_CAIRO0(close_path)
VGTK_CAIRO0(fill)
VGTK_CAIRO0(fill_preserve)
VGTK_CAIRO0(stroke)
VGTK_CAIRO0(stroke_preserve)
VGTK_CAIRO0(paint)
VGTK_CAIRO0(save)
VGTK_CAIRO0(restore)
VGTK_CAIRO0(clip)
VGTK_CAIRO1(paint_with_alpha, double)
VGTK_CAIRO1(set_line_width, double)
VGTK_CAIRO1(set_miter_limit, double)
VGTK_CAIRO1(set_line_cap, cairo_line_cap_t)
VGTK_CAIRO1(set_line_join, cairo_line_join_t)
VGTK_CAIRO1(set_antialias, cairo_antialias_t)
VGTK_CAIRO1(set_operator, cairo_operator_t)
VGTK_CAIRO1(set_fill_rule, cairo_fill_rule_t)
VGTK_CAIRO2(move_to)
VGTK_CAIRO2(line_to)
VGTK_CAIRO2(translate)
VGTK_CAIRO2(scale)
VGTK_CAIRO4(rectangle)
VGTK_CAIRO4(set_source_rgba)

EMSCRIPTEN_KEEPALIVE int
vgtk_cairo_curve_to(VgtkImage *image, double x1, double y1, double x2,
                    double y2, double x3, double y3)
{
  cairo_curve_to(image->cr, x1, y1, x2, y2, x3, y3);
  return cairo_status(image->cr) == CAIRO_STATUS_SUCCESS;
}

EMSCRIPTEN_KEEPALIVE int
vgtk_cairo_arc(VgtkImage *image, double x, double y, double radius,
               double angle1, double angle2)
{
  cairo_arc(image->cr, x, y, radius, angle1, angle2);
  return cairo_status(image->cr) == CAIRO_STATUS_SUCCESS;
}

EMSCRIPTEN_KEEPALIVE int
vgtk_cairo_set_dash(VgtkImage *image, const double *dashes, int count,
                    double offset)
{
  cairo_set_dash(image->cr, dashes, count, offset);
  return cairo_status(image->cr) == CAIRO_STATUS_SUCCESS;
}

EMSCRIPTEN_KEEPALIVE int
vgtk_cairo_set_source_surface(VgtkImage *image, VgtkImage *source,
                              double x, double y)
{
  cairo_set_source_surface(image->cr, source->surface, x, y);
  return cairo_status(image->cr) == CAIRO_STATUS_SUCCESS;
}

/* Private parity oracle only. The shipped text module is not extended;
 * the TypeScript Pango port implements the same raw cursor contract. */
#ifdef VGTK_TEXT_CURSOR_ORACLE
EMSCRIPTEN_KEEPALIVE int
vgtk_text_cursor(VgtkText *text, int byte_index, int32_t *out)
{
  if (!text || !out || byte_index < 0 ||
      (size_t) byte_index > strlen(pango_layout_get_text(text->layout)))
    return 0;
  PangoRectangle strong, weak;
  pango_layout_get_cursor_pos(text->layout, byte_index, &strong, &weak);
  out[0] = strong.x; out[1] = strong.y;
  out[2] = strong.width; out[3] = strong.height;
  out[4] = weak.x; out[5] = weak.y;
  out[6] = weak.width; out[7] = weak.height;
  return 1;
}
#endif
