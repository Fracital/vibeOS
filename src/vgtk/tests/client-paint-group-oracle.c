#include <cairo.h>
#include <emscripten/emscripten.h>
#include <stdint.h>
#include <string.h>

// Geometry is in device pixels. Compose the complete group before clipping.
EMSCRIPTEN_KEEPALIVE int vgtk_test_client_group(int width,int height,int count,
 const int32_t *rects,const double *colors,const uint8_t *rasters,uint8_t *out)
{
 cairo_surface_t *surface=cairo_image_surface_create(CAIRO_FORMAT_ARGB32,width,height);
 cairo_t *cr=cairo_create(surface);
 for(int i=0;i<count;i++){
  const int32_t *r=rects+i*11;
  cairo_save(cr);
  cairo_rectangle(cr,r[0],r[1],r[2],r[3]);
  cairo_clip(cr);
  cairo_rectangle(cr,r[4],r[5],r[6],r[7]);
  cairo_clip(cr);
  if(r[8]){
   cairo_surface_t *src=cairo_image_surface_create_for_data((unsigned char*)rasters+r[10],
    CAIRO_FORMAT_ARGB32,r[2],r[3],r[9]);
   cairo_set_source_surface(cr,src,r[0],r[1]);
   cairo_surface_destroy(src);
  }else cairo_set_source_rgba(cr,colors[i*4],colors[i*4+1],colors[i*4+2],colors[i*4+3]);
  cairo_paint(cr);
  cairo_restore(cr);
 }
 cairo_surface_flush(surface);
 int ok=!cairo_status(cr)&&!cairo_surface_status(surface);
 if(ok)memcpy(out,cairo_image_surface_get_data(surface),(size_t)width*height*4);
 cairo_destroy(cr);cairo_surface_destroy(surface);
 return ok;
}
