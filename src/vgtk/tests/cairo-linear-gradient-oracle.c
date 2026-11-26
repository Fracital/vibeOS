// Native Cairo/Pixman linear-gradient oracle; do not use browser gradients.
#include <cairo.h>
#include <emscripten/emscripten.h>
#include <stdint.h>
#include <string.h>
EMSCRIPTEN_KEEPALIVE int vgtk_test_linear_gradient(int width,int height,double scale,int extend,
 int count,const double *points,const double *stops,uint8_t *out)
{
 cairo_surface_t *surface=cairo_image_surface_create(CAIRO_FORMAT_ARGB32,width,height);
 cairo_surface_set_device_scale(surface,scale,scale);
 cairo_t *cr=cairo_create(surface);
 cairo_pattern_t *pattern=cairo_pattern_create_linear(points[0],points[1],points[2],points[3]);
 cairo_matrix_t m;
 cairo_matrix_init_translate(&m,points[4],points[5]);
 cairo_pattern_set_matrix(pattern,&m);
 cairo_pattern_set_extend(pattern,extend);
 for(int i=0;i<count;i++)cairo_pattern_add_color_stop_rgba(pattern,stops[5*i],stops[5*i+1],stops[5*i+2],stops[5*i+3],stops[5*i+4]);
 cairo_set_source(cr,pattern);cairo_set_operator(cr,CAIRO_OPERATOR_SOURCE);cairo_paint(cr);
 cairo_pattern_destroy(pattern);cairo_surface_flush(surface);
 int ok=!cairo_status(cr)&&!cairo_surface_status(surface);
 if(ok)memcpy(out,cairo_image_surface_get_data(surface),(size_t)width*height*4);
 cairo_destroy(cr);cairo_surface_destroy(surface);
 return ok;
}
