// The g_convert of mousepad.wasm, built for the host as a differential
// oracle: musl src/locale/iconv.c, iconv_close.c and the UTF-8 functions of
// src/multibyte from the Emscripten 7.0.1 sysroot that links mousepad.wasm,
// compiled as they are with their symbols renamed, under a copy of
// open_converter, g_convert_with_iconv and g_convert from GLib 2.86.0
// glib/gconvert.c that calls them. The wasm build ships no charset.alias,
// so the alias fallback of g_iconv_open never finds anything and is left
// out. Oracles define wasm_g_convert in place of g_convert.
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

export const MUSL_SRC=process.env.MOUSEPAD_MUSL_SRC??'/home/dev/src/xfce-demo/toolchains/emsdk/upstream/emscripten/system/lib/libc/musl/src';

// musl's src/internal/locale_impl.h as iconv.c and mbrtowc.c use it inside
// the UTF-8 locale iconv switches to
const localeImpl=`#include <locale.h>
#include <stdlib.h>
#undef MB_CUR_MAX
#define MB_CUR_MAX 4
static locale_t musl_shim_locale;
#define CURRENT_LOCALE musl_shim_locale
#define UTF8_LOCALE ((locale_t)0)
`;

const glue=String.raw`
#include <glib.h>
#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <iconv.h>
#include <wchar.h>

size_t musl_iconv (iconv_t cd, char **in, size_t *inb, char **out, size_t *outb);
iconv_t musl_iconv_open (const char *to, const char *from);
size_t musl_wcrtomb (char *s, wchar_t wc, mbstate_t *st);

/* musl src/locale/iconv_close.c */
int
musl_iconv_close (iconv_t cd)
{
  if (!((size_t)cd & 1)) free((void *)cd);
  return 0;
}

/* musl src/multibyte/wctomb.c */
int
musl_wctomb (char *s, wchar_t wc)
{
  if (!s) return 0;
  return musl_wcrtomb(s, wc, 0);
}

#define NUL_TERMINATOR_LENGTH 4

static gboolean
try_conversion (const char *to_codeset,
		const char *from_codeset,
		iconv_t    *cd)
{
  *cd = musl_iconv_open (to_codeset, from_codeset);

  if (*cd == (iconv_t)-1 && errno == EINVAL)
    return FALSE;

  return TRUE;
}

static GIConv
wasm_g_iconv_open (const gchar  *to_codeset,
	           const gchar  *from_codeset)
{
  iconv_t cd;

  try_conversion (to_codeset, from_codeset, &cd);

  return (cd == (iconv_t)-1) ? (GIConv)-1 : (GIConv)cd;
}

static GIConv
open_converter (const gchar *to_codeset,
		const gchar *from_codeset,
		GError     **error)
{
  GIConv cd;

  cd = wasm_g_iconv_open (to_codeset, from_codeset);

  if (cd == (GIConv) -1)
    {
      /* Something went wrong.  */
      if (error)
	{
	  if (errno == EINVAL)
	    g_set_error (error, G_CONVERT_ERROR, G_CONVERT_ERROR_NO_CONVERSION,
			 "Conversion from character set \xe2\x80\x9c%s\xe2\x80\x9d to \xe2\x80\x9c%s\xe2\x80\x9d is not supported",
			 from_codeset, to_codeset);
	  else
	    g_set_error (error, G_CONVERT_ERROR, G_CONVERT_ERROR_FAILED,
			 "Could not open converter from \xe2\x80\x9c%s\xe2\x80\x9d to \xe2\x80\x9c%s\xe2\x80\x9d",
			 from_codeset, to_codeset);
	}
    }

  return cd;
}

static int
close_converter (GIConv cd)
{
  if (cd == (GIConv) -1)
    return 0;

  return musl_iconv_close ((iconv_t) cd);
}

gchar*
wasm_g_convert_with_iconv (const gchar *str,
		           gssize       len,
		           GIConv       converter,
		           gsize       *bytes_read,
		           gsize       *bytes_written,
		           GError     **error)
{
  gchar *dest;
  gchar *outp;
  const gchar *p;
  gsize inbytes_remaining;
  gsize outbytes_remaining;
  gsize err;
  gsize outbuf_size;
  gboolean have_error = FALSE;
  gboolean done = FALSE;
  gboolean reset = FALSE;

  g_return_val_if_fail (converter != (GIConv) -1, NULL);

  if (len < 0)
    len = strlen (str);

  p = str;
  inbytes_remaining = len;
  outbuf_size = len + NUL_TERMINATOR_LENGTH;

  outbytes_remaining = outbuf_size - NUL_TERMINATOR_LENGTH;
  outp = dest = g_malloc (outbuf_size);

  while (!done && !have_error)
    {
      if (reset)
        err = musl_iconv ((iconv_t) converter, NULL, &inbytes_remaining, &outp, &outbytes_remaining);
      else
        err = musl_iconv ((iconv_t) converter, (char **)&p, &inbytes_remaining, &outp, &outbytes_remaining);

      if (err == (gsize) -1)
	{
	  switch (errno)
	    {
	    case EINVAL:
	      /* Incomplete text, do not report an error */
	      done = TRUE;
	      break;
	    case E2BIG:
	      {
		gsize used = outp - dest;

		outbuf_size *= 2;
		dest = g_realloc (dest, outbuf_size);

		outp = dest + used;
		outbytes_remaining = outbuf_size - used - NUL_TERMINATOR_LENGTH;
	      }
	      break;
	    case EILSEQ:
              g_set_error_literal (error, G_CONVERT_ERROR, G_CONVERT_ERROR_ILLEGAL_SEQUENCE,
                                   "Invalid byte sequence in conversion input");
	      have_error = TRUE;
	      break;
	    default:
              {
                int errsv = errno;

                g_set_error (error, G_CONVERT_ERROR, G_CONVERT_ERROR_FAILED,
                             "Error during conversion: %s",
                             g_strerror (errsv));
              }
	      have_error = TRUE;
	      break;
	    }
	}
      else if (err > 0)
        {
          /* @err gives the number of replacement characters used. */
          g_set_error_literal (error, G_CONVERT_ERROR, G_CONVERT_ERROR_ILLEGAL_SEQUENCE,
                               "Unrepresentable character in conversion input");
          have_error = TRUE;
        }
      else
	{
	  if (!reset)
	    {
	      /* call g_iconv with NULL inbuf to cleanup shift state */
	      reset = TRUE;
	      inbytes_remaining = 0;
	    }
	  else
	    done = TRUE;
	}
    }

  memset (outp, 0, NUL_TERMINATOR_LENGTH);

  if (bytes_read)
    *bytes_read = p - str;
  else
    {
      if ((p - str) != len)
	{
          if (!have_error)
            {
              g_set_error_literal (error, G_CONVERT_ERROR, G_CONVERT_ERROR_PARTIAL_INPUT,
                                   "Partial character sequence at end of input");
              have_error = TRUE;
            }
	}
    }

  if (bytes_written)
    *bytes_written = outp - dest;	/* Doesn't include '\0' */

  if (have_error)
    {
      g_free (dest);
      return NULL;
    }
  else
    return dest;
}

gchar*
wasm_g_convert (const gchar *str,
                gssize       len,
                const gchar *to_codeset,
                const gchar *from_codeset,
                gsize       *bytes_read,
	        gsize       *bytes_written,
	        GError     **error)
{
  gchar *res;
  GIConv cd;

  g_return_val_if_fail (str != NULL, NULL);
  g_return_val_if_fail (to_codeset != NULL, NULL);
  g_return_val_if_fail (from_codeset != NULL, NULL);

  cd = open_converter (to_codeset, from_codeset, error);

  if (cd == (GIConv) -1)
    {
      if (bytes_read)
        *bytes_read = 0;

      if (bytes_written)
        *bytes_written = 0;

      return NULL;
    }

  res = wasm_g_convert_with_iconv (str, len, cd,
			      bytes_read, bytes_written,
			      error);

  close_converter (cd);

  return res;
}
`;

// the declaration an oracle puts before its first g_convert call
export const wasmGConvertDecl=`gchar *wasm_g_convert (const gchar *str, gssize len, const gchar *to_codeset, const gchar *from_codeset, gsize *bytes_read, gsize *bytes_written, GError **error);
`;

// compile the musl objects and the glue into dir; the object paths to link
// into an oracle, or {skip} with the reason
export function buildWasmGConvert(dir,glibFlags){
	if(!existsSync(join(MUSL_SRC,'locale/iconv.c')))return {skip:'musl sources not found at '+MUSL_SRC+' (set MOUSEPAD_MUSL_SRC)'};
	const shim=join(dir,'musl-shim');
	mkdirSync(shim,{recursive:true});
	writeFileSync(join(shim,'locale_impl.h'),localeImpl);
	writeFileSync(join(dir,'wasm-g-convert.c'),glue);
	const rename=['-Dhidden=','-Diconv=musl_iconv','-Diconv_open=musl_iconv_open','-Dmbrtowc=musl_mbrtowc','-Dwcrtomb=musl_wcrtomb','-Dwctomb=musl_wctomb'];
	const objects=[];
	for(const source of ['locale/iconv.c','multibyte/mbrtowc.c','multibyte/wcrtomb.c','multibyte/internal.c']){
		const object=join(dir,'musl-'+source.replace(/\W/g,'_')+'.o');
		// no fortified wcrtomb inline from the host wchar.h under the renamed symbol
		const cc=spawnSync('cc',['-O1','-w','-std=gnu99','-U_FORTIFY_SOURCE','-D_FORTIFY_SOURCE=0','-I',shim,'-I',join(MUSL_SRC,'multibyte'),...rename,'-c',join(MUSL_SRC,source),'-o',object],{encoding:'utf8'});
		if(cc.error)return {skip:'cc is not available'};
		if(cc.status!==0)return {skip:'musl '+source+' did not compile: '+cc.stderr};
		objects.push(object);
	}
	const object=join(dir,'wasm-g-convert.o');
	const cc=spawnSync('cc',['-O1','-c',join(dir,'wasm-g-convert.c'),'-o',object,...glibFlags],{encoding:'utf8'});
	if(cc.status!==0)return {skip:'wasm-g-convert.c did not compile: '+cc.stderr};
	objects.push(object);
	return {objects};
}
