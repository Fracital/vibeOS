// Direct pinned Cairo tessellation plus Pixman trap rasterization.
#include "cairoint.h"
#include "cairo-traps-private.h"
#include <pixman.h>
#include <emscripten/emscripten.h>
#include <stdint.h>
#include <string.h>
EMSCRIPTEN_KEEPALIVE int vgtk_test_tessellate(int w,int h,int rule,int mono,const int32_t *edges,int count,uint8_t *out)
{
    cairo_polygon_t polygon;
    _cairo_polygon_init(&polygon,NULL,0);
    for(int i=0;i<count;i++){
        const int32_t *e=edges+i*7;
        cairo_line_t l={{e[0],e[1]},{e[2],e[3]}};
        _cairo_polygon_add_line(&polygon,&l,e[5],e[6],e[4]);
    }
    cairo_traps_t traps;
    _cairo_traps_init(&traps);
    int ok=!_cairo_bentley_ottmann_tessellate_polygon(&traps,&polygon,rule);
    if(ok)ok=!_cairo_bentley_ottmann_tessellate_traps(&traps,CAIRO_FILL_RULE_WINDING);
    pixman_image_t *image=pixman_image_create_bits(mono?PIXMAN_a1:PIXMAN_a8,w,h,NULL,0);
    if(!image)ok=0;
    if(ok){
        for(int i=0;i<traps.num_traps;i++){
            const cairo_trapezoid_t *t=&traps.traps[i];
            pixman_trapezoid_t p={t->top*256,t->bottom*256,{{t->left.p1.x*256,t->left.p1.y*256},{t->left.p2.x*256,t->left.p2.y*256}},{{t->right.p1.x*256,t->right.p1.y*256},{t->right.p2.x*256,t->right.p2.y*256}}};
            pixman_rasterize_trapezoid(image,&p,0,0);
        }
        const uint8_t *bits=(const uint8_t *)pixman_image_get_data(image);
        int stride=pixman_image_get_stride(image);
        for(int y=0;y<h;y++){
            if(mono)for(int x=0;x<w;x++)out[y*w+x]=(bits[y*stride+x/8]>>(x%8)&1)?255:0;
            else memcpy(out+y*w,bits+y*stride,w);
        }
    }
    if(image)pixman_image_unref(image);
    _cairo_traps_fini(&traps);_cairo_polygon_fini(&polygon);
    return ok;
}
