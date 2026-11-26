/* Test-only native hexbox and visual cursor probes, linked to pinned
 * guest Pango/Cairo archives. No independent metric approximation. */
#include <pango/pangocairo.h>
#include <emscripten/emscripten.h>
#include <stdio.h>
typedef struct { PangoLayout *layout; cairo_font_options_t *options; } VgtkText;
/* Private ABI from Pango 1.56.4 pangocairo-private.h. */
typedef struct {
 PangoCairoFont *font;
 int rows;
 double digit_width, digit_height, pad_x, pad_y, line_width, box_descent, box_height;
} HexBox;
extern HexBox *_pango_cairo_font_get_hex_box_info(PangoCairoFont *);
EMSCRIPTEN_KEEPALIVE void vgtk_test_hexbox(VgtkText *text) {
 for (GSList *lines=pango_layout_get_lines_readonly(text->layout);lines;lines=lines->next) {
  PangoLayoutLine *line=lines->data;
  for(GSList *runs=line->runs;runs;runs=runs->next) {
   PangoGlyphItem *run=runs->data;
   PangoCairoFont *font=PANGO_CAIRO_FONT(run->item->analysis.font);
   HexBox *h=_pango_cairo_font_get_hex_box_info(font);
   cairo_scaled_font_t *f=pango_cairo_font_get_scaled_font(font);
   cairo_matrix_t m,mini,ctm;
   cairo_font_extents_t e;
   cairo_scaled_font_get_font_matrix(f,&m);
   cairo_scaled_font_get_ctm(f,&ctm);
   cairo_scaled_font_extents(f,&e);
   cairo_scaled_font_get_font_matrix(pango_cairo_font_get_scaled_font(h->font),&mini);
   printf("hex %d matrix %.17g %.17g %.17g %.17g ctm %.17g %.17g mini %.17g %.17g asc %.17g desc %.17g pad %.17g %.17g digit %.17g %.17g height %.17g descent %.17g line %.17g\n",
    run->item->offset,m.xx,m.xy,m.yx,m.yy,ctm.xx,ctm.yy,mini.xx,mini.yy,e.ascent,e.descent,h->pad_x,h->pad_y,h->digit_width,h->digit_height,h->box_height,h->box_descent,h->line_width);
  }
 }
}
EMSCRIPTEN_KEEPALIVE void vgtk_test_move(VgtkText *text,int strong,int index,int trailing,int direction,int *out) {
 pango_layout_move_cursor_visually(text->layout,strong,index,trailing,direction,out,out+1);
}
