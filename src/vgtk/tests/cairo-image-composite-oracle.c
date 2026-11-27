// Public Cairo image compositor oracle. Native paint and fill operations.
#include <cairo.h>
#include <emscripten/emscripten.h>
#include <stdint.h>
#include <string.h>
EMSCRIPTEN_KEEPALIVE int vgtk_test_image_composite(int width,int height,double scale,
    int op,int shape,int aa,double opacity,const double *colors,uint32_t *out)
{
    cairo_surface_t *surface=cairo_image_surface_create(CAIRO_FORMAT_ARGB32,width,height);
    cairo_surface_set_device_scale(surface,scale,scale);
    cairo_t *cr=cairo_create(surface);
    if(colors[3]>0){
        cairo_set_source_rgba(cr,colors[0],colors[1],colors[2],colors[3]);
        cairo_paint(cr);
    }
    cairo_set_operator(cr,op);
    cairo_set_antialias(cr,aa);
    cairo_set_source_rgba(cr,colors[4],colors[5],colors[6],colors[7]);
    switch(shape){
    case 0:cairo_paint_with_alpha(cr,opacity);break;
    case 1:cairo_rectangle(cr,1.25,2.375,11.5,8.125);cairo_fill(cr);break;
    case 2:cairo_move_to(cr,1.125,1.375);cairo_line_to(cr,14.25,4.5);
        cairo_line_to(cr,5.125,12.625);cairo_close_path(cr);cairo_fill(cr);break;
    case 3:cairo_rectangle(cr,1,2,11,8);cairo_fill(cr);break;
    }
    cairo_surface_flush(surface);
    int ok=!cairo_status(cr)&&!cairo_surface_status(surface);
    if(ok)memcpy(out,cairo_image_surface_get_data(surface),(size_t)width*height*4);
    cairo_destroy(cr);cairo_surface_destroy(surface);
    return ok;
}
