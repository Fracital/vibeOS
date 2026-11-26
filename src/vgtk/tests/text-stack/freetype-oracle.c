/* Test-only direct guest FreeType oracle. No production WASM dependency. */
#include <emscripten/emscripten.h>
#include <ft2build.h>
#include FT_FREETYPE_H
#include FT_MODULE_H
#include FT_TRUETYPE_TABLES_H
#include FT_OUTLINE_H
#include <stdint.h>
#include <stdlib.h>

static FT_Library library;
EMSCRIPTEN_KEEPALIVE int ft_test_init(void)
{
	return FT_Init_FreeType(&library);
}

EMSCRIPTEN_KEEPALIVE int ft_test_interpreter(void)
{
	FT_UInt version = 0;
	if (FT_Property_Get(library, "truetype", "interpreter-version", &version))
		return -1;
	return version;
}

EMSCRIPTEN_KEEPALIVE FT_Face ft_test_open(const unsigned char *bytes, int length)
{
	FT_Face face;
	if (FT_New_Memory_Face(library, bytes, length, 0, &face))
		return NULL;
	return face;
}

EMSCRIPTEN_KEEPALIVE void ft_test_close(FT_Face face)
{
	FT_Done_Face(face);
}

EMSCRIPTEN_KEEPALIVE int ft_test_char(FT_Face face, int code)
{
	return FT_Get_Char_Index(face, code);
}

EMSCRIPTEN_KEEPALIVE int ft_test_face(FT_Face face, int32_t *out)
{
	TT_Header *head = FT_Get_Sfnt_Table(face, ft_sfnt_head);
	TT_HoriHeader *hhea = FT_Get_Sfnt_Table(face, ft_sfnt_hhea);
	TT_OS2 *os2 = FT_Get_Sfnt_Table(face, ft_sfnt_os2);
	if (!head || !hhea || !os2) return 0;
	out[0] = face->num_glyphs;
	out[1] = head->Units_Per_EM;
	out[2] = head->Index_To_Loc_Format;
	out[3] = hhea->Ascender;
	out[4] = hhea->Descender;
	out[5] = hhea->Line_Gap;
	out[6] = hhea->number_Of_HMetrics;
	out[7] = os2->sTypoAscender;
	out[8] = os2->sTypoDescender;
	out[9] = os2->sTypoLineGap;
	return 1;
}

EMSCRIPTEN_KEEPALIVE int ft_test_outline(FT_Face face, int glyph, int size26, int32_t *out, int capacity)
{
	int flags = FT_LOAD_NO_HINTING | FT_LOAD_NO_BITMAP;
	if (size26) {
		if (FT_Set_Char_Size(face, size26, size26, 72, 72)) return -3;
	} else flags |= FT_LOAD_NO_SCALE;
	if (FT_Load_Glyph(face, glyph, flags))
		return -1;
	FT_GlyphSlot slot = face->glyph;
	FT_Outline *o = &slot->outline;
	int n = 5 + o->n_points * 3 + o->n_contours;
	if (n > capacity) return -2;
	*out++ = slot->metrics.horiAdvance;
	*out++ = !!(o->flags & FT_OUTLINE_OVERLAP);
	*out++ = o->n_points;
	*out++ = o->n_contours;
	*out++ = slot->metrics.horiBearingX;
	for (int i = 0; i < o->n_points; i++) {
		*out++ = o->points[i].x;
		*out++ = o->points[i].y;
		*out++ = FT_CURVE_TAG(o->tags[i]);
	}
	for (int i = 0; i < o->n_contours; i++) *out++ = o->contours[i];
	return n;
}

EMSCRIPTEN_KEEPALIVE int ft_test_mulfix(int a, int b)
{
	return FT_MulFix(a, b);
}

EMSCRIPTEN_KEEPALIVE int ft_test_divfix(int a, int b)
{
	return FT_DivFix(a, b);
}

EMSCRIPTEN_KEEPALIVE int ft_test_kern(FT_Face face, int left, int right)
{
	FT_Vector v;
	if (FT_Get_Kerning(face, left, right, FT_KERNING_UNSCALED, &v)) return 0x7fffffff;
	return v.x;
}

/* Direct no-hint bitmap at a nominal size and a 26.6 origin shift. */
EMSCRIPTEN_KEEPALIVE int ft_test_bitmap(FT_Face face, int glyph, int size26,
	int dx, int dy, int mode, int32_t *out)
{
	if (FT_Set_Char_Size(face, size26, size26, 72, 72)) return 1;
	if (FT_Load_Glyph(face, glyph, FT_LOAD_NO_HINTING | FT_LOAD_NO_BITMAP)) return 2;
	FT_GlyphSlot slot = face->glyph;
	FT_Outline_Translate(&slot->outline, dx, dy);
	if (FT_Render_Glyph(slot, (FT_Render_Mode)mode)) return 3;
	out[0] = slot->bitmap.width;
	out[1] = slot->bitmap.rows;
	out[2] = slot->bitmap.pitch;
	out[3] = slot->bitmap_left;
	out[4] = slot->bitmap_top;
	out[5] = slot->bitmap.pixel_mode;
	out[6] = (intptr_t)slot->bitmap.buffer;
	return 0;
}
