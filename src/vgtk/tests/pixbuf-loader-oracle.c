/* Oracle for theme/ioPng.ts and theme/ioGif.ts: the real gdk-pixbuf 2.44.8
 * gdk_pixbuf__png_image_load (over libpng 1.6.60, the versions the wasm
 * build links) or gdk_pixbuf__gif_image_load, built by
 * build-pixbuf-loader-oracle.sh with -DORACLE_PNG or -DORACLE_GIF. Prints
 * one line per file: "ERR", or "OK width height has_alpha" and the pixels
 * as RGBA hex (alpha 255 for an RGB pixbuf). */
#define GDK_PIXBUF_COMPILATION
#ifdef ORACLE_PNG
#include "io-png.c"
#define LOAD gdk_pixbuf__png_image_load
#else
#include "io-gif.c"
#define LOAD gdk_pixbuf__gif_image_load
#endif
int main (int argc, char **argv)
{
  for (int a = 1; a < argc; a++)
    {
      FILE *f = fopen (argv[a], "rb");
      GError *e = NULL;
      GdkPixbuf *p = f ? LOAD (f, &e) : NULL;
      if (f)
        fclose (f);
      if (e)
        g_error_free (e);
      if (!p)
        {
          printf ("ERR\n");
          continue;
        }
      int w = gdk_pixbuf_get_width (p), h = gdk_pixbuf_get_height (p);
      int n = gdk_pixbuf_get_n_channels (p), rs = gdk_pixbuf_get_rowstride (p);
      const guchar *px = gdk_pixbuf_get_pixels (p);
      printf ("OK %d %d %d ", w, h, gdk_pixbuf_get_has_alpha (p));
      for (int y = 0; y < h; y++)
        for (int x = 0; x < w; x++)
          {
            const guchar *q = px + y * rs + x * n;
            printf ("%02x%02x%02x%02x", q[0], q[1], q[2], n == 4 ? q[3] : 255);
          }
      printf ("\n");
      g_object_unref (p);
    }
  return 0;
}
