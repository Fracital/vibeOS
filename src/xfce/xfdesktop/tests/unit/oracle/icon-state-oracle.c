/* Direct host Cairo oracle for xfdesktop-icon-view.c state operators. */
#include <cairo.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
int main(void) {
    uint32_t input[] = {0,0x01010000,0x80402010,0x7f007f00,0xffc83264,0xff000000,0xfffefefe,0x20201008};
    printf("{\"cairo\":\"%s\",\"cases\":[", cairo_version_string());
    for (int flags=0;flags<8;flags++) {
        uint32_t pixels[8];
        memcpy(pixels,input,sizeof(input));
        cairo_surface_t *s=cairo_image_surface_create_for_data((unsigned char *)pixels,CAIRO_FORMAT_ARGB32,8,1,32);
        cairo_t *cr=cairo_create(s);
        if(flags&1) {
            cairo_set_operator(cr,CAIRO_OPERATOR_MULTIPLY);
            cairo_set_source_rgba(cr,0.42,0.51,0.61,0.8);
            cairo_mask_surface(cr,s,0,0);
        }
        if(flags&2) {
            cairo_set_operator(cr,CAIRO_OPERATOR_ATOP);
            cairo_set_source_rgba(cr,0.12,0.4,0.8,0.4);
            cairo_paint(cr);
        }
        if(flags&4) {
            cairo_set_operator(cr,CAIRO_OPERATOR_COLOR_DODGE);
            cairo_set_source_rgb(cr,0.2,0.2,0.2);
            cairo_mask_surface(cr,s,0,0);
        }
        cairo_surface_flush(s);
        if(flags) printf(",");
        printf("{\"flags\":%d,\"input\":[",flags);
        for(int i=0;i<8;i++) printf("%s%u",i?",":"",input[i]);
        printf("],\"expected\":[");
        for(int i=0;i<8;i++) printf("%s%u",i?",":"",pixels[i]);
        printf("]}");
        cairo_destroy(cr);
        cairo_surface_destroy(s);
    }
    printf("]}\n");
    return 0;
}
