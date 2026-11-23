#include <hb.h>
#include <hb-ot.h>
#include <stdio.h>

int main(void) {
	hb_blob_t *blob = hb_blob_create_from_file_or_fail("/font.ttf");
	if (hb_blob_get_length(blob) < 1000) {
		fprintf(stderr, "FAIL missing actual OpenType font data\n");
		hb_blob_destroy(blob);
		return 1;
	}
	hb_face_t *face = hb_face_create(blob, 0);
	hb_font_t *font = hb_font_create(face);
	hb_ot_font_set_funcs(font);
	hb_font_set_scale(font, 1000, 1000);
	hb_buffer_t *buffer = hb_buffer_create();
	hb_buffer_add_utf8(buffer, "office", -1, 0, -1);
	hb_buffer_guess_segment_properties(buffer);
	hb_shape(font, buffer, NULL, 0);
	unsigned int count = 0;
	hb_glyph_info_t *infos = hb_buffer_get_glyph_infos(buffer, &count);
	hb_glyph_position_t *positions = hb_buffer_get_glyph_positions(buffer, NULL);
	int advance = 0;
	for (unsigned int i = 0; i < count; ++i)
		advance += positions[i].x_advance;
	int valid = count > 0 && count <= 6 && advance > 0 && infos != NULL;
	printf("%s hb_shape office glyphs=%u first_gid=%u advance=%d\n",
	       valid ? "PASS" : "FAIL", count,
	       count > 0 ? infos[0].codepoint : 0, advance);
	hb_buffer_destroy(buffer);
	hb_font_destroy(font);
	hb_face_destroy(face);
	hb_blob_destroy(blob);
	return !valid;
}
