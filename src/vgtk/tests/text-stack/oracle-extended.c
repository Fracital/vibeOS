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

/* Extended layout options for test-only raw ABI. All lengths are Pango units.
 * Tabs are triples: position, alignment, decimal codepoint. */
EMSCRIPTEN_KEEPALIVE int vgtk_text_set_layout_options(VgtkText *text, int indent, int spacing,
 int justify, int justify_last, int auto_dir, const int *tabs, int n_tabs)
{
 if (!text || n_tabs < 0 || (n_tabs && !tabs)) return 0;
 PangoLayout *l = text->layout;
 pango_layout_set_indent(l, indent);
 pango_layout_set_spacing(l, spacing);
 pango_layout_set_justify(l, justify);
 pango_layout_set_justify_last_line(l, justify_last);
 pango_layout_set_auto_dir(l, auto_dir);
 PangoTabArray *a = n_tabs ? pango_tab_array_new(n_tabs, FALSE) : NULL;
 for(int i=0;i<n_tabs;i++) {
  pango_tab_array_set_tab(a,i,tabs[i*3+1],tabs[i*3]);
  pango_tab_array_set_decimal_point(a,i,tabs[i*3+2]);
 }
 pango_layout_set_tabs(l,a);
 if(a) pango_tab_array_free(a);
 return 1;
}
EMSCRIPTEN_KEEPALIVE void vgtk_test_linebreak_data(void) {
 int first=0,prev=g_unichar_break_type(0);
 for(int cp=1;cp<=0x110000;cp++) {
  int next=cp==0x110000?-1:g_unichar_break_type(cp);
  if(next!=prev) { printf("%X %X %d\n",first,cp-1,prev); first=cp;prev=next; }
 }
}
EMSCRIPTEN_KEEPALIVE int vgtk_test_breaks(const char *text,int len,int *out,int cap) {
 int n=g_utf8_strlen(text,len)+1;
 if(n>cap) return -1;
 PangoLogAttr *attrs=g_new0(PangoLogAttr,n);
 pango_get_log_attrs(text,len,0,pango_language_from_string("en-US"),attrs,n);
 for(int i=0;i<n;i++)out[i]=attrs[i].is_line_break | (attrs[i].is_char_break<<1) |
  (attrs[i].break_inserts_hyphen<<2) | (attrs[i].break_removes_preceding<<3) | (attrs[i].is_mandatory_break<<4);
 g_free(attrs);return n;
}
EMSCRIPTEN_KEEPALIVE int vgtk_test_raw_bytes(VgtkText *text, const char *bytes,int len,int *out) {
 if(!text || !bytes || len<0 || !out)return 0;
 pango_layout_set_attributes(text->layout,NULL);
 pango_layout_set_text(text->layout,bytes,len);
 PangoRectangle ink,logical;
 pango_layout_get_extents(text->layout,&ink,&logical);
 out[0]=ink.x;out[1]=ink.y;out[2]=ink.width;out[3]=ink.height;
 out[4]=logical.x;out[5]=logical.y;out[6]=logical.width;out[7]=logical.height;
 out[8]=pango_layout_get_baseline(text->layout);out[9]=pango_layout_get_unknown_glyphs_count(text->layout);
 return 1;
}
EMSCRIPTEN_KEEPALIVE int vgtk_test_index_to_pos(VgtkText *text,int index,int *out) {
 PangoRectangle r;
 pango_layout_index_to_pos(text->layout,index,&r);
 out[0]=r.x;out[1]=r.y;out[2]=r.width;out[3]=r.height;
 return 1;
}
EMSCRIPTEN_KEEPALIVE int vgtk_test_xy_to_index(VgtkText *text,int x,int y,int *out) {
 out[0]=pango_layout_xy_to_index(text->layout,x,y,out+1,out+2);
 return 1;
}
