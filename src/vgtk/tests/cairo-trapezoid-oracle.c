// Direct guest pixman trapezoid oracle. Coordinates are signed 16.16.
#include <pixman.h>
#include <emscripten/emscripten.h>
#include <stdint.h>
#include <string.h>
EMSCRIPTEN_KEEPALIVE int vgtk_test_trapezoids(int width,int height,int mono,
    const int32_t *coords,int count,uint8_t *out)
{
    pixman_image_t *image = pixman_image_create_bits(mono?PIXMAN_a1:PIXMAN_a8,width,height,NULL,0);
    if (!image) return 0;
    for(int i=0;i<count;i++) {
        const int32_t *p=coords+i*10;
        pixman_trapezoid_t t={p[0],p[1],{{p[2],p[3]},{p[4],p[5]}},{{p[6],p[7]},{p[8],p[9]}}};
        pixman_rasterize_trapezoid(image,&t,0,0);
    }
    const uint8_t *bits=(const uint8_t *)pixman_image_get_data(image);
    int stride=pixman_image_get_stride(image);
    for(int y=0;y<height;y++) {
        if(mono) for(int x=0;x<width;x++) out[y*width+x]=(bits[y*stride+x/8]>>(x%8)&1)?255:0;
        else memcpy(out+y*width,bits+y*stride,width);
    }
    pixman_image_unref(image);
    return 1;
}
