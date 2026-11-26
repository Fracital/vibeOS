/* Public Cairo path copy oracle: return device fixed coordinates, no raster. */
#include <cairo.h>
#include <emscripten/emscripten.h>
#include <stdint.h>
EMSCRIPTEN_KEEPALIVE int vgtk_test_fixed_path(double dpr, double tol,
    const double *commands, int count, int flat, int32_t *out, int capacity)
{
    cairo_surface_t *s = cairo_image_surface_create(CAIRO_FORMAT_A8, 1, 1);
    cairo_t *cr = cairo_create(s);
    cairo_surface_set_device_scale(s, dpr, dpr);
    cairo_set_tolerance(cr, tol);
    for (int i=0; i<count; i++) {
        const double *p=commands+7*i;
        switch ((int)p[0]) {
        case 0: cairo_move_to(cr,p[1],p[2]); break;
        case 1: cairo_line_to(cr,p[1],p[2]); break;
        case 2: cairo_curve_to(cr,p[1],p[2],p[3],p[4],p[5],p[6]); break;
        case 3: cairo_close_path(cr); break;
        case 4: cairo_rectangle(cr,p[1],p[2],p[3],p[4]); break;
        case 5: cairo_translate(cr,p[1],p[2]); break;
        case 6: cairo_scale(cr,p[1],p[2]); break;
        case 7: cairo_arc(cr,p[1],p[2],p[3],p[4],p[5]); break;
        case 8: cairo_arc_negative(cr,p[1],p[2],p[3],p[4],p[5]); break;
        case 9: cairo_new_sub_path(cr); break;
        case 10: cairo_new_path(cr); break;
        case 11: cairo_save(cr); break;
        case 12: cairo_restore(cr); break;
        }
    }
    cairo_identity_matrix(cr);
    cairo_path_t *path=flat?cairo_copy_path_flat(cr):cairo_copy_path(cr);
    int n=0;
    if(path->status==CAIRO_STATUS_SUCCESS) {
        for(int i=0;i<path->num_data;i+=path->data[i].header.length) {
            cairo_path_data_t *p=path->data+i;
            int len=p->header.length;
            if(n+1+2*(len-1)>capacity){n=-1;break;}
            out[n++]=p->header.type;
            for(int j=1;j<len;j++) {
                out[n++]=(int32_t)(p[j].point.x*dpr*256);
                out[n++]=(int32_t)(p[j].point.y*dpr*256);
            }
        }
    } else n=-2;
    cairo_path_destroy(path);
    cairo_destroy(cr);
    cairo_surface_destroy(s);
    return n;
}
