// GTK 3.24 gtkcssshadowvalue.c and gtkcairoblur.c outset shadow geometry.
// Render through pinned Cairo with the GTK triple box filter and A8 masks.
#include "cairo-gtk-button-oracle.c"
#include <stdlib.h>
static double factor(void){return 3*sqrt(2*M_PI)/4;}
static int extent(double radius){return floor(radius*factor()*1.5+.5);}
static void pass(unsigned char *data,int stride,int height,int d,int shift,int vertical){
 int length=vertical?height:stride,lines=vertical?stride:height;
 unsigned char *tmp=malloc(length);
 int offset=d%2?d/2:(d-shift)/2;
 for(int j=0;j<lines;j++){
  int sum=0;
  for(int i=-d+offset;i<length+offset;i++){
   if(i>=0&&i<length)sum+=data[vertical?i*stride+j:j*stride+i];
   if(i>=offset){
    if(i>=d)sum-=data[vertical?(i-d)*stride+j:j*stride+i-d];
    tmp[i-offset]=(sum+d/2)/d;
   }
  }
  for(int i=0;i<length;i++)data[vertical?i*stride+j:j*stride+i]=tmp[i];
 }
 free(tmp);
}
static void blur(cairo_surface_t *s,double radius,int x,int y){
 int r=radius;if(r<=1)return;
 cairo_surface_flush(s);
 unsigned char *d=cairo_image_surface_get_data(s);
 int stride=cairo_image_surface_get_stride(s),h=cairo_image_surface_get_height(s),n=factor()*r;
 for(int vertical=1;vertical>=0;vertical--){
  if(vertical?!y:!x)continue;
  if(n%2){pass(d,stride,h,n,0,vertical);pass(d,stride,h,n,0,vertical);pass(d,stride,h,n,0,vertical);}
  else {pass(d,stride,h,n,1,vertical);pass(d,stride,h,n,-1,vertical);pass(d,stride,h,n+1,0,vertical);}
 }
 cairo_surface_mark_dirty(s);
}
static Box grow(Box b,double d){double s[4]={-d,-d,-d,-d};return shrink(b,s);}
static void region_clip(cairo_t *cr,cairo_region_t *r){
 cairo_new_path(cr);
 for(int i=0;i<cairo_region_num_rectangles(r);i++){cairo_rectangle_int_t q;cairo_region_get_rectangle(r,i,&q);cairo_rectangle(cr,q.x,q.y,q.width,q.height);}
 cairo_clip(cr);
}
static void draw_shadow(cairo_t *cr,Box b,double radius,int bx,int by,const double *rgba,int repeat){
 double x1,y1,x2,y2;cairo_clip_extents(cr,&x1,&y1,&x2,&y2);if(x2<=x1||y2<=y1)return;
 color(cr,rgba);
 if(!bx&&!by){cairo_set_fill_rule(cr,CAIRO_FILL_RULE_EVEN_ODD);rounded(cr,b);cairo_fill(cr);return;}
 int x=floor(x1),y=floor(y1),w=ceil(x2)-x,h=ceil(y2)-y,crad=extent(radius);
 double sx,sy;cairo_surface_get_device_scale(cairo_get_target(cr),&sx,&sy);
 if(repeat){if(!bx)w=1;if(!by)h=1;}
 cairo_surface_t *s=cairo_image_surface_create(CAIRO_FORMAT_A8,sx*(w+(bx?2*crad:0)),sy*(h+(by?2*crad:0)));
 cairo_surface_set_device_scale(s,sx,sy);cairo_surface_set_device_offset(s,sx*((bx?crad:0)-x),sy*((by?crad:0)-y));
 cairo_t *tmp=cairo_create(s);cairo_set_fill_rule(tmp,CAIRO_FILL_RULE_EVEN_ODD);rounded(tmp,b);cairo_fill(tmp);
 blur(s,sx*radius,bx,by);color(cr,rgba);
 cairo_pattern_t *p=cairo_pattern_create_for_surface(s);if(repeat)cairo_pattern_set_extend(p,CAIRO_EXTEND_REPEAT);cairo_mask(cr,p);
 cairo_pattern_destroy(p);cairo_destroy(tmp);cairo_surface_destroy(s);
}
static void outset(cairo_t *cr,Box outer,double radius,double dx,double dy,double spread,const double *rgba){
 cairo_save(cr);
 int e=extent(radius);double outside=spread+e+fmax(fabs(dx),fabs(dy));
 cairo_set_fill_rule(cr,CAIRO_FILL_RULE_EVEN_ODD);rounded(cr,outer);
 Box clip=grow(outer,outside);cairo_rectangle(cr,clip.x,clip.y,clip.w,clip.h);cairo_clip(cr);
 Box b=outer;b.x+=dx;b.y+=dy;b=grow(b,spread);
 if(radius<=1){draw_shadow(cr,b,radius,0,0,rgba,0);cairo_restore(cr);return;}
 cairo_rectangle_int_t r={floor(b.x-e),floor(b.y-e),0,0};r.width=ceil(b.x+b.w+e)-r.x;r.height=ceil(b.y+b.h+e)-r.y;
 cairo_region_t *remaining=cairo_region_create_rectangle(&r);
 for(int i=0;i<4;i++){
  int left=i==0||i==3,top=i<2;
  double rx=b.r[i][0],ry=b.r[i][1];
  int x1=floor(left?b.x-e:b.x+b.w-rx-e),x2=ceil(left?b.x+rx+e:b.x+b.w+e);
  int y1=floor(top?b.y-e:b.y+b.h-ry-e),y2=ceil(top?b.y+ry+e:b.y+b.h+e);
  r=(cairo_rectangle_int_t){x1,y1,x2-x1,y2-y1};
  double otherX=left?fmax(b.r[1][0],b.r[2][0]):fmax(b.r[0][0],b.r[3][0]);
  double otherY=top?fmax(b.r[2][1],b.r[3][1]):fmax(b.r[0][1],b.r[1][1]);
  int overlap=left?x2>floor(b.x+b.w-otherX-e):ceil(b.x+otherX+e)>x1;
  overlap|=top?y2>floor(b.y+b.h-otherY-e):ceil(b.y+otherY+e)>y1;
  cairo_save(cr);region_clip(cr,remaining);cairo_rectangle(cr,r.x,r.y,r.width,r.height);cairo_clip(cr);
  if(overlap)draw_shadow(cr,b,radius,1,1,rgba,0);
  else{
   cairo_surface_t *s=cairo_image_surface_create(CAIRO_FORMAT_A8,r.width+e,r.height+e);
   cairo_t *tmp=cairo_create(s);Box c={e,e,2*r.width,2*r.height,{{rx,ry},{0,0},{0,0},{0,0}}};
   rounded(tmp,c);cairo_fill(tmp);blur(s,radius,1,1);
   color(cr,rgba);cairo_pattern_t *p=cairo_pattern_create_for_surface(s);
   cairo_matrix_t m;cairo_matrix_init_scale(&m,left?1:-1,top?1:-1);cairo_matrix_translate(&m,-(left?x1:x2),-(top?y1:y2));cairo_pattern_set_matrix(p,&m);cairo_mask(cr,p);
   cairo_pattern_destroy(p);cairo_destroy(tmp);cairo_surface_destroy(s);
  }
  cairo_restore(cr);cairo_region_subtract_rectangle(remaining,&r);
 }
 for(int i=0;i<4;i++){
  int vertical=i==0||i==2,x1,x2,y1,y2;
  if(vertical){x1=floor(b.x-e);x2=ceil(b.x+b.w+e);}
  else if(i==3){x1=floor(b.x-e);x2=ceil(b.x+e);}
  else {x1=floor(b.x+b.w-e);x2=ceil(b.x+b.w+e);}
  if(!vertical){y1=floor(b.y-e);y2=ceil(b.y+b.h+e);}
  else if(i==0){y1=floor(b.y-e);y2=ceil(b.y+e);}
  else {y1=floor(b.y+b.h-e);y2=ceil(b.y+b.h+e);}
  r=(cairo_rectangle_int_t){x1,y1,x2-x1,y2-y1};
  cairo_save(cr);region_clip(cr,remaining);cairo_rectangle(cr,r.x,r.y,r.width,r.height);cairo_clip(cr);draw_shadow(cr,b,radius,!vertical,vertical,rgba,1);cairo_restore(cr);cairo_region_subtract_rectangle(remaining,&r);
 }
 cairo_save(cr);region_clip(cr,remaining);draw_shadow(cr,b,radius,0,0,rgba,0);cairo_restore(cr);cairo_region_destroy(remaining);cairo_restore(cr);
}
EMSCRIPTEN_KEEPALIVE int vgtk_test_gtk_outset(int w,int h,double scale,const double *v,uint32_t *out){
 // box x,y,w,h; 8 corner radii; offset x,y,radius,spread; color; backdrop.
 cairo_surface_t *s=cairo_image_surface_create(CAIRO_FORMAT_ARGB32,w,h);
 cairo_surface_set_device_scale(s,scale,scale);cairo_t *cr=cairo_create(s);
 color(cr,v+20);cairo_paint(cr);Box b={v[0],v[1],v[2],v[3],{{0}}};memcpy(b.r,v+4,8*sizeof(double));
 outset(cr,b,v[14],v[12],v[13],v[15],v+16);
 cairo_surface_flush(s);int stride=cairo_image_surface_get_stride(s);
 for(int j=0;j<h;j++)memcpy(out+j*w,cairo_image_surface_get_data(s)+j*stride,w*4);
 int ok=cairo_status(cr)==CAIRO_STATUS_SUCCESS;cairo_destroy(cr);cairo_surface_destroy(s);return ok;
}

EMSCRIPTEN_KEEPALIVE int vgtk_test_gtk_button_box(int w,int h,double scale,int margin,const double *v,uint32_t *out){
 cairo_surface_t *s=cairo_image_surface_create(CAIRO_FORMAT_ARGB32,w,h);
 cairo_surface_set_device_scale(s,scale,scale);cairo_t *cr=cairo_create(s);
 color(cr,v+32);cairo_paint(cr);Box b={margin,margin,w/scale-2*margin,h/scale-2*margin,{{0}}};
 memcpy(b.r,v,8*sizeof(double));
 outset(cr,b,v[57],v[55],v[56],v[58],v+59);
 paint_button(cr,b,v);
 cairo_surface_flush(s);int stride=cairo_image_surface_get_stride(s);
 for(int j=0;j<h;j++)memcpy(out+j*w,cairo_image_surface_get_data(s)+j*stride,w*4);
 int ok=cairo_status(cr)==CAIRO_STATUS_SUCCESS;cairo_destroy(cr);cairo_surface_destroy(s);return ok;
}
