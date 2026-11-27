// GTK 3.24 rounded box, render_frame_fill, background layer and zero-blur
// inset shadow geometry, using the pinned native Cairo and Pixman.
#include <cairo.h>
#include <emscripten/emscripten.h>
#include <stdint.h>
#include <math.h>
#include <string.h>
typedef struct {double x,y,w,h,r[4][2];} Box;
static Box shrink(Box b,const double *s){
 b.x+=s[3];b.y+=s[0];b.w-=s[1]+s[3];b.h-=s[0]+s[2];
 for(int i=0;i<4;i++){
  if(b.r[i][0])b.r[i][0]-=s[i==0||i==3?3:1];
  if(b.r[i][1])b.r[i][1]-=s[i<2?0:2];
  if(b.r[i][0]<=0||b.r[i][1]<=0)b.r[i][0]=b.r[i][1]=0;
 }
 return b;
}
static void ellipse(cairo_t *cr,Box b,int i,double a,double z,int negative){
 double rx=b.r[i][0],ry=b.r[i][1],x=b.x+(i==0||i==3?rx:b.w-rx),y=b.y+(i<2?ry:b.h-ry);
 if(rx<=0||ry<=0){cairo_line_to(cr,x,y);return;}
 cairo_surface_t *s=cairo_image_surface_create(CAIRO_FORMAT_ARGB32,1,1);
 cairo_t *tmp=cairo_create(s);
 if(negative)cairo_arc_negative(tmp,0,0,1,a,z);else cairo_arc(tmp,0,0,1,a,z);
 cairo_path_t *p=cairo_copy_path(tmp);p->data[0].header.type=CAIRO_PATH_LINE_TO;
 cairo_save(cr);cairo_translate(cr,x,y);cairo_scale(cr,rx,ry);cairo_append_path(cr,p);cairo_restore(cr);
 cairo_path_destroy(p);cairo_destroy(tmp);cairo_surface_destroy(s);
}
static void rounded(cairo_t *cr,Box b){
 const double a[]={M_PI,-M_PI/2,0,M_PI/2},z[]={3*M_PI/2,0,M_PI/2,M_PI};
 cairo_new_sub_path(cr);
 for(int i=0;i<4;i++)ellipse(cr,b,i,a[i],z[i],0);
 cairo_close_path(cr);
}
static void side(cairo_t *cr,Box b,Box inner,int i,const double *widths){
 if(widths[i]==0)return;
 double p=widths[(i+3)%4],n=widths[(i+1)%4],q=M_PI/4;
 double a[]={p?5*q:M_PI,p?7*q:3*M_PI/2,p?q:0,p?3*q:M_PI/2};
 double m[]={3*M_PI/2,0,M_PI/2,M_PI};
 double z[]={n?7*q:0,n?q:M_PI/2,n?3*q:M_PI,n?5*q:3*M_PI/2};
 int j=(i+1)%4;
 cairo_new_sub_path(cr);ellipse(cr,b,i,a[i],m[i],0);ellipse(cr,b,j,m[i],z[i],0);
 ellipse(cr,inner,j,z[i],m[i],1);ellipse(cr,inner,i,m[i],a[i],1);cairo_close_path(cr);
}
static void color(cairo_t *cr,const double *p){cairo_set_source_rgba(cr,p[0],p[1],p[2],p[3]);}
static int same(const double *a,const double *b){return a[0]==b[0]&&a[1]==b[1]&&a[2]==b[2]&&a[3]==b[3];}
EMSCRIPTEN_KEEPALIVE int vgtk_test_gtk_button(int w,int h,double scale,const double *v,uint32_t *out){
 // 8 radii, 4 widths, 16 border colors, 4 background, 4 backdrop,
 // 2 clip/origin flags, 1 gradient flag, 2 gradient RGBA stops,
 // 1 inset flag, 3 inset geometry, 4 inset color.
 cairo_surface_t *s=cairo_image_surface_create(CAIRO_FORMAT_ARGB32,w,h);
 cairo_surface_set_device_scale(s,scale,scale);cairo_t *cr=cairo_create(s);
 Box b={0,0,w/scale,h/scale,{{0}}};
 memcpy(b.r,v,8*sizeof(double));
 double f=1;
 f=fmin(f,b.w/(b.r[0][0]+b.r[1][0]));f=fmin(f,b.h/(b.r[1][1]+b.r[2][1]));
 f=fmin(f,b.w/(b.r[2][0]+b.r[3][0]));f=fmin(f,b.h/(b.r[3][1]+b.r[0][1]));
 for(int i=0;i<4;i++)for(int j=0;j<2;j++)b.r[i][j]*=f;
 Box inner=shrink(b,v+8),clip=v[36]?inner:b,origin=v[37]?inner:b;
 color(cr,v+32);cairo_paint(cr);color(cr,v+28);rounded(cr,clip);cairo_fill(cr);
 if(v[38]){
  cairo_save(cr);rounded(cr,clip);cairo_clip(cr);
  cairo_translate(cr,origin.x,origin.y);
  cairo_pattern_t *p=cairo_pattern_create_linear(0,origin.h/2,0,-origin.h/2);
  cairo_pattern_set_extend(p,CAIRO_EXTEND_PAD);
  cairo_pattern_add_color_stop_rgba(p,2/origin.h,v[39],v[40],v[41],v[42]);
  cairo_pattern_add_color_stop_rgba(p,1,v[43],v[44],v[45],v[46]);
  cairo_rectangle(cr,0,0,origin.w,origin.h);cairo_translate(cr,origin.w/2,origin.h/2);
  cairo_set_source(cr,p);cairo_fill(cr);cairo_pattern_destroy(p);cairo_restore(cr);
 }
 if(v[47]){
  cairo_save(cr);rounded(cr,inner);cairo_clip(cr);
  Box shifted=inner;shifted.x+=v[48];shifted.y+=v[49];
  double spread[4]={v[50],v[50],v[50],v[50]};shifted=shrink(shifted,spread);
  cairo_set_fill_rule(cr,CAIRO_FILL_RULE_EVEN_ODD);
  if(shifted.w>0&&shifted.h>0)rounded(cr,shifted);
  cairo_rectangle(cr,inner.x,inner.y,inner.w,inner.h);
  color(cr,v+51);cairo_fill(cr);cairo_restore(cr);
 }
 cairo_set_fill_rule(cr,CAIRO_FILL_RULE_EVEN_ODD);
 const double *c=v+12;
 if(same(c,c+4)&&same(c,c+8)&&same(c,c+12)){color(cr,c);rounded(cr,b);rounded(cr,inner);cairo_fill(cr);}
 else {
  int done=0;
  for(int i=0;i<4;i++)if(!(done&(1<<i))){
   for(int j=i;j<4;j++)if(same(c+i*4,c+j*4)){done|=1<<j;side(cr,b,inner,j,v+8);}
   color(cr,c+i*4);cairo_fill(cr);
  }
 }
 cairo_surface_flush(s);int stride=cairo_image_surface_get_stride(s);
 for(int j=0;j<h;j++)memcpy(out+j*w,cairo_image_surface_get_data(s)+j*stride,w*4);
 int ok=cairo_status(cr)==CAIRO_STATUS_SUCCESS;cairo_destroy(cr);cairo_surface_destroy(s);return ok;
}
