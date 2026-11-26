// Native default GOOD image source oracle, ARGB32 EXTEND_NONE.
#include <cairo.h>
#include <emscripten/emscripten.h>
#include <stdint.h>
#include <string.h>
EMSCRIPTEN_KEEPALIVE int vgtk_test_image_pattern(int w,int h,double scale,
    int sw,int sh,const uint32_t *pixels,const double *matrix,int op,uint32_t *out)
{
    cairo_surface_t *src=cairo_image_surface_create(CAIRO_FORMAT_ARGB32,sw,sh);
    memcpy(cairo_image_surface_get_data(src),pixels,(size_t)sw*sh*4);
    cairo_surface_mark_dirty(src);
    cairo_surface_t *dst=cairo_image_surface_create(CAIRO_FORMAT_ARGB32,w,h);
    cairo_surface_set_device_scale(dst,scale,scale);
    cairo_t *cr=cairo_create(dst);
    if(op!=1){cairo_set_source_rgba(cr,.18,.36,.57,.47);cairo_paint(cr);}
    cairo_pattern_t *pattern=cairo_pattern_create_for_surface(src);
    cairo_matrix_t m;
    cairo_matrix_init(&m,matrix[0]*scale,matrix[1]*scale,matrix[2]*scale,matrix[3]*scale,matrix[4],matrix[5]);
    cairo_pattern_set_matrix(pattern,&m);
    cairo_set_source(cr,pattern);
    cairo_set_operator(cr,op);
    cairo_paint(cr);
    cairo_surface_flush(dst);
    int ok=!cairo_status(cr)&&!cairo_surface_status(dst);
    if(ok)memcpy(out,cairo_image_surface_get_data(dst),(size_t)w*h*4);
    cairo_pattern_destroy(pattern);cairo_destroy(cr);cairo_surface_destroy(dst);cairo_surface_destroy(src);
    return ok;
}
