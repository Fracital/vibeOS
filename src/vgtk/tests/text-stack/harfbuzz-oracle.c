// Test-only direct HarfBuzz 10.4.0 OpenType shaping on the guest font bytes.
#include <emscripten/emscripten.h>
#include <hb.h>
#include <hb-ot.h>
#include <stdint.h>

EMSCRIPTEN_KEEPALIVE hb_font_t *hb_test_font(const char *bytes, unsigned len, unsigned index)
{
    hb_blob_t *blob = hb_blob_create(bytes,len,HB_MEMORY_MODE_DUPLICATE,0,0);
    hb_face_t *face = hb_face_create(blob,index);
    hb_font_t *font = hb_font_create(face);
    hb_ot_font_set_funcs(font);
    hb_face_destroy(face);
    hb_blob_destroy(blob);
    return font;
}

EMSCRIPTEN_KEEPALIVE void hb_test_close(hb_font_t *font) { hb_font_destroy(font); }

EMSCRIPTEN_KEEPALIVE int hb_test_shape(hb_font_t *font, const char *text, int len,
    int scale, const char *script, const char *language, int rtl,
    int32_t *out, unsigned cap)
{
    hb_font_set_scale(font,scale,scale);
    hb_buffer_t *b = hb_buffer_create();
    hb_buffer_set_direction(b,rtl?HB_DIRECTION_RTL:HB_DIRECTION_LTR);
    hb_buffer_set_script(b,hb_script_from_string(script,-1));
    hb_buffer_set_language(b,hb_language_from_string(language,-1));
    hb_buffer_set_cluster_level(b,HB_BUFFER_CLUSTER_LEVEL_MONOTONE_CHARACTERS);
    hb_buffer_set_flags(b,HB_BUFFER_FLAG_BOT|HB_BUFFER_FLAG_EOT);
    hb_buffer_add_utf8(b,text,len,0,len);
    hb_shape(font,b,0,0);
    unsigned n=hb_buffer_get_length(b);
    if (n>cap/6) {hb_buffer_destroy(b); return -1;}
    hb_glyph_info_t *i=hb_buffer_get_glyph_infos(b,0);
    hb_glyph_position_t *p=hb_buffer_get_glyph_positions(b,0);
    for(unsigned k=0;k<n;k++) {
        out[k*6]=i[k].codepoint;out[k*6+1]=i[k].cluster;
        out[k*6+2]=p[k].x_advance;out[k*6+3]=p[k].y_advance;
        out[k*6+4]=p[k].x_offset;out[k*6+5]=p[k].y_offset;
    }
    hb_buffer_destroy(b);return n;
}
