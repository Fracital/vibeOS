/* Internal Cairo pen/dash oracle, using guest build headers and archives.
 * No private C structs cross the JS interface. */
#include "cairoint.h"
#include "cairo-stroke-dash-private.h"
#include <emscripten/emscripten.h>
#include <stdint.h>

EMSCRIPTEN_KEEPALIVE int vgtk_test_pen(double radius,double tol,
    const double *matrix,const int32_t *vectors,int count,int32_t *out,int capacity)
{
    cairo_matrix_t m;
    cairo_matrix_init(&m,matrix[0],matrix[1],matrix[2],matrix[3],matrix[4],matrix[5]);
    cairo_pen_t pen;
    if(_cairo_pen_init(&pen,radius,tol,&m))return -1;
    int n=pen.num_vertices;
    if(1+6*n+6*count>capacity){_cairo_pen_fini(&pen);return -2;}
    int k=0;
    out[k++]=n;
    for(int i=0;i<n;i++){
        cairo_pen_vertex_t *v=pen.vertices+i;
        out[k++]=v->point.x;out[k++]=v->point.y;
        out[k++]=v->slope_cw.dx;out[k++]=v->slope_cw.dy;
        out[k++]=v->slope_ccw.dx;out[k++]=v->slope_ccw.dy;
    }
    for(int i=0;i<count;i++){
        cairo_slope_t a={vectors[4*i],vectors[4*i+1]},b={vectors[4*i+2],vectors[4*i+3]};
        out[k++]=_cairo_pen_find_active_cw_vertex_index(&pen,&a);
        out[k++]=_cairo_pen_find_active_ccw_vertex_index(&pen,&a);
        _cairo_pen_find_active_cw_vertices(&pen,&a,&b,out+k,out+k+1);k+=2;
        _cairo_pen_find_active_ccw_vertices(&pen,&a,&b,out+k,out+k+1);k+=2;
    }
    _cairo_pen_fini(&pen);
    return k;
}
EMSCRIPTEN_KEEPALIVE int vgtk_test_dash(const double *dashes,int count,double offset,
    const double *steps,int num_steps,double *out,int capacity)
{
    cairo_surface_t *s=cairo_image_surface_create(CAIRO_FORMAT_A8,1,1);
    cairo_t *cr=cairo_create(s);
    cairo_set_dash(cr,dashes,count,offset);
    if(cairo_status(cr)){cairo_destroy(cr);cairo_surface_destroy(s);return -1;}
    cairo_stroke_style_t style;
    _cairo_stroke_style_init(&style);
    style.num_dashes=cairo_get_dash_count(cr);
    if(style.num_dashes)style.dash=malloc(style.num_dashes*sizeof(double));
    cairo_get_dash(cr,style.dash,&style.dash_offset);
    if(2+style.num_dashes+4*(num_steps+1)>capacity){
        _cairo_stroke_style_fini(&style);cairo_destroy(cr);cairo_surface_destroy(s);return -2;
    }
    int k=0;out[k++]=style.num_dashes;out[k++]=style.dash_offset;
    for(unsigned i=0;i<style.num_dashes;i++)out[k++]=style.dash[i];
    cairo_stroker_dash_t dash={0};
    _cairo_stroker_dash_init(&dash,&style);
    if(dash.dashed)for(int i=0;i<=num_steps;i++){
        if(i)_cairo_stroker_dash_step(&dash,steps[i-1]);
        out[k++]=dash.dash_index;out[k++]=dash.dash_on;
        out[k++]=dash.dash_starts_on;out[k++]=dash.dash_remain;
    }
    _cairo_stroke_style_fini(&style);cairo_destroy(cr);cairo_surface_destroy(s);
    return k;
}
