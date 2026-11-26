// gtkcssimagelinear.c's draw geometry, linked to the pinned Cairo/Pixman.
#include <cairo.h>
#include <emscripten/emscripten.h>
#include <math.h>
#include <stdint.h>
#include <string.h>
EMSCRIPTEN_KEEPALIVE int vgtk_test_gtk_linear_image(int w,int h,double scale,double angle,int repeat,int n,const double *data,uint32_t *out) {
 cairo_surface_t *surface=cairo_image_surface_create(CAIRO_FORMAT_ARGB32,w,h);
 cairo_surface_set_device_scale(surface,scale,scale);
 cairo_t *cr=cairo_create(surface);
 double width=w/scale,height=h/scale,x,y;
 angle=fmod(angle,360);if(angle<0)angle+=360;
 if(angle==0){x=0;y=-height;}else if(angle==90){x=width;y=0;}
 else if(angle==180){x=0;y=height;}else if(angle==270){x=-width;y=0;}
 else {double a=width,b=height,p=tan(angle*M_PI/180),slope=-1/p;
  if(angle>180)a=-a;if(angle<90||angle>270)b=-b;
  double c=b-p*a;x=c/(slope-p);y=p*x+c;}
 double length=sqrt(x*x+y*y),start=0,end=1;
 if(repeat){start=data[0]==0?0:data[1]/(data[0]==1?length:100);end=start;
  for(int i=0;i<n;i++){const double *s=data+6*i;if(s[0])end=fmax(end,s[1]/(s[0]==1?length:100));}
  if(!data[6*(n-1)])end=fmax(end,1);}
 cairo_pattern_t *pattern=cairo_pattern_create_linear(x*(start-.5),y*(start-.5),x*(end-.5),y*(end-.5));
 cairo_pattern_set_extend(pattern,repeat?CAIRO_EXTEND_REPEAT:CAIRO_EXTEND_PAD);
 double offset=start;int last=-1;
 for(int i=0;i<n;i++){
  const double *s=data+6*i;double pos;
  if(!s[0]){if(i==0)pos=0;else if(i==n-1)pos=1;else continue;}
  else pos=s[1]/(s[0]==1?length:100);
  pos=fmax(pos,offset);double step=(pos-offset)/(i-last);
  for(last++;last<=i;last++){const double *t=data+6*last;offset+=step;cairo_pattern_add_color_stop_rgba(pattern,(offset-start)/(end-start),t[2],t[3],t[4],t[5]);}
  offset=pos;last=i;
 }
 cairo_rectangle(cr,0,0,width,height);cairo_translate(cr,width/2,height/2);cairo_set_source(cr,pattern);cairo_fill(cr);
 cairo_surface_flush(surface);int stride=cairo_image_surface_get_stride(surface);
 for(int j=0;j<h;j++)memcpy(out+j*w,cairo_image_surface_get_data(surface)+j*stride,w*4);
 int ok=cairo_status(cr)==CAIRO_STATUS_SUCCESS;cairo_pattern_destroy(pattern);cairo_destroy(cr);cairo_surface_destroy(surface);return ok;
}
