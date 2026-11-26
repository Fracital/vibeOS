/* Cairo public path fill oracle, with actual device scale. */
#include <cairo.h>
#include <emscripten/emscripten.h>
#include <string.h>
EMSCRIPTEN_KEEPALIVE int vgtk_test_stroke(int w,int h,double dpr,int cap,int join,int aa,double tol,double lw,double ml,
    const double *cmd,int count,unsigned char *out)
{
    cairo_surface_t *s=cairo_image_surface_create(CAIRO_FORMAT_A8,w,h);
    cairo_surface_set_device_scale(s,dpr,dpr);
    cairo_t *cr=cairo_create(s);
    cairo_set_line_cap(cr,cap); cairo_set_line_join(cr,join); cairo_set_line_width(cr,lw); cairo_set_miter_limit(cr,ml);
    cairo_set_antialias(cr,aa);
    cairo_set_tolerance(cr,tol);
    cairo_set_source_rgba(cr,1,1,1,1);
    for(int i=0;i<count;i++){
        const double *p=cmd+7*i;
        switch((int)p[0]){
        case 0:cairo_move_to(cr,p[1],p[2]);break;
        case 1:cairo_line_to(cr,p[1],p[2]);break;
        case 2:cairo_curve_to(cr,p[1],p[2],p[3],p[4],p[5],p[6]);break;
        case 3:cairo_close_path(cr);break;
        case 4:cairo_rectangle(cr,p[1],p[2],p[3],p[4]);break;
        case 5:cairo_translate(cr,p[1],p[2]);break;
        case 6:cairo_scale(cr,p[1],p[2]);break;
        case 7:cairo_arc(cr,p[1],p[2],p[3],p[4],p[5]);break;
        }
    }
    cairo_stroke(cr);
    cairo_surface_flush(s);
    int ok=!cairo_status(cr)&&!cairo_surface_status(s);
    if(ok)for(int y=0;y<h;y++)memcpy(out+y*w,cairo_image_surface_get_data(s)+y*cairo_image_surface_get_stride(s),w);
    cairo_destroy(cr);cairo_surface_destroy(s);
    return ok;
}

// Diagnostic native outline. Read the actual private context path and
// invoke the same polygon stroker as cairo-spans-compositor.c.
#include "cairoint.h"
#include "cairo-default-context-private.h"
EMSCRIPTEN_KEEPALIVE int vgtk_test_stroke_edges(int w,int h,double dpr,int cap,int join,double tol,
    double lw,double ml,const double *cmd,int count,int32_t *out,int capacity,int limited)
{
    cairo_surface_t *s=cairo_image_surface_create(CAIRO_FORMAT_A8,w,h);
    cairo_surface_set_device_scale(s,dpr,dpr);
    cairo_t *cr=cairo_create(s);
    cairo_set_line_cap(cr,cap);cairo_set_line_join(cr,join);cairo_set_line_width(cr,lw);
    cairo_set_miter_limit(cr,ml);cairo_set_tolerance(cr,tol);
    for(int i=0;i<count;i++){
        const double *p=cmd+7*i;
        switch((int)p[0]){
        case 0:cairo_move_to(cr,p[1],p[2]);break;
        case 1:cairo_line_to(cr,p[1],p[2]);break;
        case 2:cairo_curve_to(cr,p[1],p[2],p[3],p[4],p[5],p[6]);break;
        case 3:cairo_close_path(cr);break;
        case 5:cairo_translate(cr,p[1],p[2]);break;
        case 6:cairo_scale(cr,p[1],p[2]);break;
        case 7:cairo_arc(cr,p[1],p[2],p[3],p[4],p[5]);break;
        }
    }
    cairo_default_context_t *ctx=(cairo_default_context_t *)cr;
    cairo_matrix_t m,device,inv;
    cairo_get_matrix(cr,&m);
    cairo_matrix_init_scale(&device,dpr,dpr);
    cairo_matrix_multiply(&m,&m,&device);inv=m;
    if(cairo_matrix_invert(&inv)){cairo_destroy(cr);cairo_surface_destroy(s);return -1;}
    cairo_polygon_t polygon;
    cairo_box_t limits={{0,0},{w*256,h*256}};
    _cairo_polygon_init(&polygon,&limits,limited);
    cairo_status_t status=_cairo_path_fixed_stroke_to_polygon(ctx->path,&ctx->gstate->stroke_style,&m,&inv,tol,&polygon);
    int n=polygon.num_edges;
    if(status||n*7>capacity)n=-1;
    else for(int i=0;i<n;i++){
        cairo_edge_t *e=polygon.edges+i;
        out[i*7]=e->line.p1.x;out[i*7+1]=e->line.p1.y;
        out[i*7+2]=e->line.p2.x;out[i*7+3]=e->line.p2.y;
        out[i*7+4]=e->dir;out[i*7+5]=e->top;out[i*7+6]=e->bottom;
    }
    _cairo_polygon_fini(&polygon);cairo_destroy(cr);cairo_surface_destroy(s);
    return n;
}
