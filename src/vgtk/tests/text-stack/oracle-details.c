/* Test-only detail exports linked alongside the unchanged 98b5ebb bridge.
 * Pango 1.56.4: pango-renderer.c:pango_renderer_draw_layout_line and
 * pangocairo-render.c:pango_cairo_renderer_show_text_glyphs.
 * Cairo 1.18.7: cairo-image-compositor.c:composite_glyphs, PHASE, POSITION.
 * Query the actual Cairo glyph cache, not a second FreeType configuration.
 */
#include "cairoint.h"
#include "cairo-scaled-font-private.h"
#include "cairo-image-surface-private.h"
#include <emscripten/emscripten.h>
#include <pango/pangocairo.h>
#include <pango/pangofc-font.h>

typedef struct {
	PangoLayout *layout;
	cairo_font_options_t *options;
} VgtkText;

static void word(GByteArray *bytes, int32_t value)
{
	uint32_t le = GUINT32_TO_LE((uint32_t)value);
	g_byte_array_append(bytes, (const guint8 *)&le, sizeof(le));
}

static void string(GByteArray *bytes, const char *value)
{
	size_t length = value ? strlen(value) : 0;
	word(bytes, length);
	if (length)
		g_byte_array_append(bytes, (const guint8 *)value, length);
}

static void rect(GByteArray *bytes, PangoRectangle *r)
{
	word(bytes, r->x);
	word(bytes, r->y);
	word(bytes, r->width);
	word(bytes, r->height);
}

static int phase(double position)
{
	return (int)(floor(4 * (position + .125)) - 4 * floor(position + .125));
}

/* The byte stream has length-prefixed nested line/run/glyph records.
 * Glyph cache data is native Cairo format, including stride padding.
 * Empty/unknown Pango glyphs have no ordinary Cairo mask (format -1).
 */
EMSCRIPTEN_KEEPALIVE GByteArray *
vgtk_test_text_details(VgtkText *text, double scale, double x, double y)
{
	GByteArray *bytes = g_byte_array_new();
	cairo_surface_t *surface = cairo_image_surface_create(CAIRO_FORMAT_ARGB32, 1, 1);
	cairo_surface_set_device_scale(surface, scale, scale);
	cairo_t *cr = cairo_create(surface);
	cairo_set_font_options(cr, text->options);
	PangoLayoutIter *iter = pango_layout_get_iter(text->layout);
	word(bytes, pango_layout_is_wrapped(text->layout));
	word(bytes, pango_layout_is_ellipsized(text->layout));
	word(bytes, pango_layout_get_line_count(text->layout));
	do {
		PangoLayoutLine *line = pango_layout_iter_get_line_readonly(iter);
		PangoRectangle ink, logical;
		pango_layout_iter_get_line_extents(iter, &ink, &logical);
		int baseline = pango_layout_iter_get_baseline(iter);
		word(bytes, line->start_index);
		word(bytes, line->length);
		word(bytes, baseline);
		word(bytes, pango_layout_line_get_resolved_direction(line));
		rect(bytes, &ink);
		rect(bytes, &logical);
		word(bytes, g_slist_length(line->runs));
		int x_off = 0;
		for (GSList *l = line->runs; l; l = l->next) {
			PangoGlyphItem *run = l->data;
			PangoItem *item = run->item;
			PangoFont *font = item->analysis.font;
			PangoGlyphString *glyphs = run->glyphs;
			PangoRectangle run_logical;
			pango_glyph_string_extents(glyphs, font, NULL, &run_logical);
			x_off += run->start_x_offset;
			int y_off = run->y_offset;
			if (item->analysis.flags & PANGO_ANALYSIS_FLAG_CENTERED_BASELINE) {
				int adjustment = run_logical.y + run_logical.height / 2;
				if (((run_logical.y | run_logical.height) & (PANGO_SCALE - 1)) == 0)
					adjustment = PANGO_UNITS_ROUND(adjustment);
				y_off += adjustment;
			}
			word(bytes, item->offset);
			word(bytes, item->length);
			word(bytes, item->analysis.level);
			word(bytes, item->analysis.flags);
			word(bytes, logical.x + x_off);
			word(bytes, baseline - y_off);
			word(bytes, run->start_x_offset);
			word(bytes, run->end_x_offset);
			FcChar8 *path = NULL;
			int face = -1;
			if (PANGO_IS_FC_FONT(font)) {
				FcPattern *pattern = pango_fc_font_get_pattern(PANGO_FC_FONT(font));
				FcPatternGetString(pattern, FC_FILE, 0, &path);
				FcPatternGetInteger(pattern, FC_INDEX, 0, &face);
			}
			string(bytes, (const char *)path);
			word(bytes, face);
			PangoFontDescription *description = pango_font_describe(font);
			char *desc = pango_font_description_to_string(description);
			string(bytes, desc);
			g_free(desc);
			pango_font_description_free(description);
			word(bytes, glyphs->num_glyphs);
			cairo_scaled_font_t *pango_font = pango_cairo_font_get_scaled_font(PANGO_CAIRO_FONT(font));
			if (!pango_font || cairo_scaled_font_status(pango_font))
				goto fail;
			cairo_set_scaled_font(cr, pango_font);
			cairo_scaled_font_t *scaled = cairo_get_scaled_font(cr);
			if (cairo_scaled_font_status(scaled))
				goto fail;
			_cairo_scaled_font_freeze_cache(scaled);
			int advance = 0;
			for (int i = 0; i < glyphs->num_glyphs; i++) {
				PangoGlyphInfo *g = &glyphs->glyphs[i];
				double gx = scale * (x + (double)(logical.x + x_off + advance + g->geometry.x_offset) / PANGO_SCALE);
				double gy = scale * (y + (double)(baseline - y_off + g->geometry.y_offset) / PANGO_SCALE);
				word(bytes, g->glyph);
				word(bytes, item->offset + glyphs->log_clusters[i]);
				word(bytes, g->geometry.width);
				word(bytes, g->geometry.x_offset);
				word(bytes, g->geometry.y_offset);
				word(bytes, floor(gx + .125));
				word(bytes, floor(gy + .125));
				word(bytes, phase(gx));
				word(bytes, phase(gy));
				advance += g->geometry.width;
				if (g->glyph == PANGO_GLYPH_EMPTY || (g->glyph & PANGO_GLYPH_UNKNOWN_FLAG)) {
					word(bytes, -1);
					continue;
				}
				unsigned long key = g->glyph | (phase(gx) << 24) | (phase(gy) << 26);
				cairo_scaled_glyph_t *glyph = NULL;
				cairo_int_status_t status = _cairo_scaled_glyph_lookup(scaled, key,
					CAIRO_SCALED_GLYPH_INFO_SURFACE | CAIRO_SCALED_GLYPH_INFO_METRICS, NULL, &glyph);
				if (status || !glyph || !glyph->surface) {
					_cairo_scaled_font_thaw_cache(scaled);
					goto fail;
				}
				cairo_image_surface_t *mask = glyph->surface;
				word(bytes, mask->format);
				word(bytes, pixman_image_get_component_alpha(mask->pixman_image));
				word(bytes, mask->width);
				word(bytes, mask->height);
				word(bytes, mask->stride);
				word(bytes, mask->base.device_transform.x0);
				word(bytes, mask->base.device_transform.y0);
				word(bytes, glyph->x_advance);
				word(bytes, glyph->y_advance);
				size_t size = mask->stride * mask->height;
				word(bytes, size);
				if (size)
					g_byte_array_append(bytes, mask->data, size);
			}
			_cairo_scaled_font_thaw_cache(scaled);
			x_off += pango_glyph_string_get_width(glyphs) + run->end_x_offset;
		}
	} while (pango_layout_iter_next_line(iter));
	pango_layout_iter_free(iter);
	cairo_destroy(cr);
	cairo_surface_destroy(surface);
	return bytes;

fail:
	pango_layout_iter_free(iter);
	cairo_destroy(cr);
	cairo_surface_destroy(surface);
	g_byte_array_unref(bytes);
	return NULL;
}

EMSCRIPTEN_KEEPALIVE unsigned char *
vgtk_test_details_data(GByteArray *bytes)
{
	return bytes->data;
}

EMSCRIPTEN_KEEPALIVE int
vgtk_test_details_size(GByteArray *bytes)
{
	return bytes->len;
}

EMSCRIPTEN_KEEPALIVE void
vgtk_test_details_free(GByteArray *bytes)
{
	g_byte_array_unref(bytes);
}
