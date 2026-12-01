// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-file.c open and save,
// differential against the same upstream code compiled with the host GLib,
// converting through the g_convert of mousepad.wasm (musl iconv, see
// tests/wasm-g-convert.mjs) as the wasm build does.
// Run: node --test src/xfce/mousepad/mousepad-file.test.mjs
//
// Compared fields, per open: retval, GError domain, code and message, the
// resulting encoding charset, write_bom, line_ending, read-only state and the
// buffer text byte for byte. Per save: success, GError domain, code and
// message, the encoding after the save, the end of line appended to the
// buffer, the saved file bytes, the backup file bytes (or its absence), the
// file mode and whether a symlink is still a symlink. Normalized: the etag
// string itself (services.fs reports mtime in milliseconds, so the TS etag
// has millisecond usec; only its effect, a WRONG_ETAG or not, is compared)
// and the temp file name GIO uses, which never reaches the result.
import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,writeFileSync,readFileSync,rmSync,mkdirSync,chmodSync,symlinkSync,lstatSync,statSync} from 'node:fs';
import * as nodefs from 'node:fs/promises';
import {constants as osConstants,tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildWasmGConvert,wasmGConvertDecl} from './tests/wasm-g-convert.mjs';

// vgtk and mousepad sources use bundler-style extensionless relative imports
registerHooks({resolve(specifier,context,next){
	if(/^\.\.?\//.test(specifier)&&!/\.[cm]?[jt]s$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier+'.ts',context.parentURL);
		if(existsSync(url))return {url:url.href,shortCircuit:true};
	}
	// TypeScript sources that name a sibling module by its emitted .js name
	if(/^\.\.?\/.*\.js$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier.replace(/\.js$/,'.ts'),context.parentURL);
		if(!existsSync(new URL(specifier,context.parentURL))&&existsSync(url))return {url:url.href,shortCircuit:true};
	}
	return next(specifier,context);
}});
const mf=await import('./mousepad-file.ts');
const enc=await import('./mousepad-encoding.ts');

// mousepad_file_open, mousepad_file_prepare_save_contents, mousepad_file_save
// and mousepad_file_replace_contents copied from mousepad-file.c with
// MousepadEncoding as charset strings, GtkTextBuffer as a GString whose insert
// keeps the g_return_if_fail of gtk_text_buffer_emit_insert, and no dialogs:
// the confirm encoding answer comes from the command line
const oracleSource=String.raw`
#include <gio/gio.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <errno.h>
`+wasmGConvertDecl+String.raw`
#define g_convert wasm_g_convert

enum { ERROR_READING_FAILED = -1, ERROR_CONVERTING_FAILED = -2, ERROR_ENCODING_NOT_VALID = -3, ERROR_FILE_STATUS_FAILED = -4 };
enum { MOUSEPAD_EOL_UNIX, MOUSEPAD_EOL_MAC, MOUSEPAD_EOL_DOS };

typedef struct
{
  GString *buffer;
  GFile *location;
  gchar *etag;
  gboolean readonly;
  const gchar *encoding;
  int line_ending;
  gboolean write_bom;
} File;

static const gchar *
mousepad_encoding_read_bom (const gchar *contents, gsize length, gsize *bom_length)
{
  const guchar *bom = (const guchar *) contents;
  const gchar *encoding = NULL;
  gsize bytes = 0;
  switch (bom[0])
    {
    case 0x2b:
      if (length >= 4 && (bom[1] == 0x2f && bom[2] == 0x76) && (bom[3] == 0x38 || bom[3] == 0x39 || bom[3] == 0x2b || bom[3] == 0x2f))
        { bytes = 4; encoding = "UTF-7"; }
      break;
    case 0xef:
      if (length >= 3 && bom[1] == 0xbb && bom[2] == 0xbf) { bytes = 3; encoding = "UTF-8"; }
      break;
    case 0xfe:
      if (length >= 2 && bom[1] == 0xff) { bytes = 2; encoding = "UTF-16BE"; }
      break;
    case 0xff:
      if (length >= 4 && bom[1] == 0xfe && bom[2] == 0x00 && bom[3] == 0x00) { bytes = 4; encoding = "UTF-32LE"; }
      else if (length >= 2 && bom[1] == 0xfe) { bytes = 2; encoding = "UTF-16LE"; }
      break;
    case 0x00:
      if (length >= 4 && bom[1] == 0x00 && bom[2] == 0xfe && bom[3] == 0xff) { bytes = 4; encoding = "UTF-32BE"; }
      break;
    }
  if (bom_length != NULL)
    *bom_length = bytes;
  return encoding;
}

static void
mousepad_encoding_write_bom (const gchar **encoding, gsize *length, gchar **contents)
{
  guchar bom[4];
  gsize bytes = 0, n;
  if (!g_strcmp0 (*encoding, "UTF-7") || !g_strcmp0 (*encoding, "UTF-8"))
    { *encoding = "UTF-8"; bom[0] = 0xef; bom[1] = 0xbb; bom[2] = 0xbf; bytes = 3; }
  else if (!g_strcmp0 (*encoding, "UTF-16BE")) { bom[0] = 0xfe; bom[1] = 0xff; bytes = 2; }
  else if (!g_strcmp0 (*encoding, "UTF-16LE")) { bom[0] = 0xff; bom[1] = 0xfe; bytes = 2; }
  else if (!g_strcmp0 (*encoding, "UTF-32BE")) { bom[0] = 0x00; bom[1] = 0x00; bom[2] = 0xfe; bom[3] = 0xff; bytes = 4; }
  else if (!g_strcmp0 (*encoding, "UTF-32LE")) { bom[0] = 0xff; bom[1] = 0xfe; bom[2] = 0x00; bom[3] = 0x00; bytes = 4; }
  else return;
  *contents = g_renew (gchar, *contents, *length + bytes + 1);
  memmove (*contents + bytes, *contents, *length + 1);
  for (n = 0; n < bytes; n++)
    (*contents)[n] = bom[n];
  *length += bytes;
}

static void
buffer_insert (GString *buffer, const gchar *text, gssize len)
{
  if (len < 0)
    len = strlen (text);
  if (!g_utf8_validate (text, len, NULL))
    return;
  g_string_append_len (buffer, text, len);
}

static gint
mousepad_file_open (File *file, gboolean must_exist, gboolean ignore_bom, gboolean make_valid, int confirm, GError **error)
{
  const gchar *bom_encoding;
  GFile *location = g_object_ref (file->location);
  GFileInfo *fileinfo;
  const gchar *charset, *bom_charset, *endc, *n, *m;
  gchar *contents = NULL, *etag, *temp;
  gsize file_size, written, bom_length;
  gint retval = ERROR_READING_FAILED;

  if (!g_file_load_contents (location, NULL, &contents, &file_size, &etag, error)
      && (error == NULL || g_error_matches (*error, G_IO_ERROR, G_IO_ERROR_NOT_FOUND))
      && !must_exist)
    {
      g_clear_error (error);
      g_object_unref (location);
      return 0;
    }
  else if (G_LIKELY (error == NULL || *error == NULL))
    {
      g_free (file->etag);
      file->etag = etag;
      g_string_truncate (file->buffer, 0);
      if (G_LIKELY (file_size > 0))
        {
          charset = file->encoding;
          if (!ignore_bom)
            {
              bom_encoding = mousepad_encoding_read_bom (contents, file_size, &bom_length);
              if (G_UNLIKELY (bom_encoding != NULL))
                {
                  bom_charset = bom_encoding;
                  if (!g_strcmp0 (file->encoding, "UTF-8") || !g_strcmp0 (file->encoding, bom_encoding)
                      || confirm != GTK_RESPONSE_YES_VALUE)
                    {
                      file->write_bom = TRUE;
                      file_size -= bom_length;
                      /* upstream g_memdup ()s exactly file_size bytes and may then read
                       * one byte past them: give that byte the NUL the TS port assumes */
                      temp = g_malloc0 (file_size + 1);
                      memcpy (temp, contents + bom_length, file_size);
                      g_free (contents);
                      contents = temp;
                      file->encoding = bom_encoding;
                      charset = bom_charset;
                    }
                }
            }
          if (g_strcmp0 (file->encoding, "UTF-8"))
            {
              temp = g_convert (contents, file_size, "UTF-8", charset, NULL, &written, error);
              if (temp == NULL)
                {
                  retval = ERROR_CONVERTING_FAILED;
                  goto failed;
                }
              else
                {
                  file_size = written;
                  g_free (contents);
                  contents = temp;
                }
            }
          if (!g_utf8_validate (contents, file_size, &endc))
            {
              if (!make_valid)
                {
                  retval = ERROR_ENCODING_NOT_VALID;
                  g_set_error (error, G_CONVERT_ERROR, G_CONVERT_ERROR_ILLEGAL_SEQUENCE,
                               "Invalid byte sequence in conversion input");
                  goto failed;
                }
              else
                {
                  temp = g_utf8_make_valid (contents, file_size);
                  g_free (contents);
                  contents = temp;
                  g_utf8_validate (contents, -1, &endc);
                }
            }
          for (n = contents; n < endc; n = g_utf8_next_char (n))
            {
              if (G_LIKELY (*n == '\n'))
                {
                  file->line_ending = MOUSEPAD_EOL_UNIX;
                  break;
                }
              else if (*n == '\r')
                {
                  n = g_utf8_next_char (n);
                  file->line_ending = (*n == '\n') ? MOUSEPAD_EOL_DOS : MOUSEPAD_EOL_MAC;
                  break;
                }
            }
          if (file->line_ending == MOUSEPAD_EOL_UNIX)
            buffer_insert (file->buffer, contents, file_size);
          else
            {
              for (n = m = contents; n < endc; n = g_utf8_next_char (n))
                {
                  if (G_UNLIKELY (*n == '\r'))
                    {
                      if (G_LIKELY (n - m > 0))
                        buffer_insert (file->buffer, m, n - m);
                      m = g_utf8_next_char (n);
                      if (*m != '\n')
                        buffer_insert (file->buffer, "\n", 1);
                    }
                }
              if (G_LIKELY (n - m > 0))
                buffer_insert (file->buffer, m, n - m);
            }
        }
      retval = 0;
      if (G_LIKELY (fileinfo = g_file_query_info (location, G_FILE_ATTRIBUTE_ACCESS_CAN_WRITE,
                                                  G_FILE_QUERY_INFO_NONE, NULL, error)))
        {
          file->readonly = !g_file_info_get_attribute_boolean (fileinfo, G_FILE_ATTRIBUTE_ACCESS_CAN_WRITE);
          g_object_unref (fileinfo);
        }
      else
        retval = ERROR_FILE_STATUS_FAILED;
failed:
      if (G_UNLIKELY (retval != 0))
        g_string_truncate (file->buffer, 0);
      g_object_unref (location);
      g_free (contents);
    }
  return retval;
}

static gboolean
is_symlink (GFile *file)
{
  return g_file_query_file_type (file, G_FILE_QUERY_INFO_NOFOLLOW_SYMLINKS, NULL) == G_FILE_TYPE_SYMBOLIC_LINK;
}

static gboolean
mousepad_file_prepare_save_contents (File *file, gboolean add_last_eol, gchar **out_contents, gsize *out_length, gchar **out_eol, GError **error)
{
  gchar **chunks;
  gchar *contents, *p, *encoded;
  const gchar *charset, *eol = NULL;
  gsize length, written;

  contents = g_strdup (file->buffer->str);
  length = strlen (contents);
  if (file->line_ending == MOUSEPAD_EOL_MAC)
    {
      for (p = contents; *p != '\0'; p++)
        if (G_UNLIKELY (*p == '\n'))
          *p = '\r';
    }
  else if (file->line_ending == MOUSEPAD_EOL_DOS)
    {
      chunks = g_strsplit (contents, "\n", -1);
      g_free (contents);
      contents = g_strjoinv ("\r\n", chunks);
      g_strfreev (chunks);
      length = strlen (contents);
    }
  if (length > 0 && add_last_eol)
    {
      switch (file->line_ending)
        {
        case MOUSEPAD_EOL_UNIX:
          if (contents[length - 1] != '\n')
            { contents = g_renew (gchar, contents, length + 2); contents[length] = '\n'; length++; eol = "\n"; }
          break;
        case MOUSEPAD_EOL_MAC:
          if (contents[length - 1] != '\r')
            { contents = g_renew (gchar, contents, length + 2); contents[length] = '\r'; length++; eol = "\r"; }
          break;
        case MOUSEPAD_EOL_DOS:
          if (contents[length - 1] != '\n' || (length > 1 && contents[length - 2] != '\r'))
            { contents = g_renew (gchar, contents, length + 3); contents[length] = '\r'; contents[length + 1] = '\n'; length += 2; eol = "\r\n"; }
          break;
        }
      contents[length] = '\0';
    }
  if (g_strcmp0 (file->encoding, "UTF-8"))
    {
      charset = file->encoding;
      if (G_UNLIKELY (charset == NULL))
        {
          g_set_error (error, G_CONVERT_ERROR, G_CONVERT_ERROR_NO_CONVERSION, "Unsupported character set");
          g_free (contents);
          return FALSE;
        }
      encoded = g_convert (contents, length, charset, "UTF-8", NULL, &written, error);
      if (G_UNLIKELY (encoded == NULL))
        {
          g_free (contents);
          return FALSE;
        }
      g_free (contents);
      contents = encoded;
      length = written;
    }
  if (file->write_bom)
    mousepad_encoding_write_bom (&(file->encoding), &length, &contents);
  *out_contents = contents;
  *out_length = length;
  if (out_eol != NULL && eol != NULL)
    *out_eol = g_strdup (eol);
  return TRUE;
}

static gboolean
mousepad_file_save (File *file, gboolean forced, gboolean add_last_eol, gboolean make_backup, GError **error)
{
  gchar *contents, *eol = NULL, *etag = NULL;
  gsize length;
  const gchar *use_etag;

  if (!mousepad_file_prepare_save_contents (file, add_last_eol, &contents, &length, &eol, error))
    return FALSE;
  use_etag = forced ? NULL : file->etag;
  if (is_symlink (file->location) && !g_file_test (g_file_peek_path (file->location), G_FILE_TEST_EXISTS))
    use_etag = NULL;
  if (!g_file_replace_contents (file->location, contents, length, use_etag, make_backup,
                                G_FILE_CREATE_NONE, &etag, NULL, error))
    {
      g_free (contents);
      g_free (eol);
      return FALSE;
    }
  g_free (file->etag);
  file->etag = etag;
  if (eol != NULL)
    {
      g_string_append (file->buffer, eol);
      printf ("EOL %s ", eol[0] == '\n' ? "0a" : eol[1] ? "0d0a" : "0d");
      g_free (eol);
    }
  else
    printf ("EOL - ");
  g_free (contents);
  return TRUE;
}

static void
puthex (const gchar *buf, gsize len)
{
  if (len == 0)
    fputs ("-", stdout);
  for (gsize i = 0; i < len; i++)
    printf ("%02x", (guchar) buf[i]);
}

static void
puterror (GError *error)
{
  if (error)
    printf ("ERR %s %d %s\n", g_quark_to_string (error->domain), error->code, error->message);
  else
    printf ("ERR -\n");
}

/* open PATH CHARSET IGNORE_BOM MAKE_VALID MUST_EXIST CONFIRM
 * save PATH CHARSET EOL BOM ADD_LAST_EOL MAKE_BACKUP ETAG HEXTEXT
 * uri PATH, errno N */
int
main (int argc, char **argv)
{
  File file = { g_string_new (NULL), NULL, NULL, FALSE, NULL, MOUSEPAD_EOL_UNIX, FALSE };
  GError *error = NULL;
  if (!strcmp (argv[1], "uri"))
    {
      gchar *uri = g_filename_to_uri (argv[2], NULL, NULL);
      printf ("%s\n", uri);
      return 0;
    }
  if (!strcmp (argv[1], "errno"))
    {
      for (int i = 2; i < argc; i++)
        printf ("%d %s\n", g_io_error_from_errno (atoi (argv[i])), g_strerror (atoi (argv[i])));
      return 0;
    }
  file.location = g_file_new_for_path (argv[2]);
  file.encoding = strcmp (argv[3], "-") ? argv[3] : NULL;
  if (!strcmp (argv[1], "open"))
    {
      gint retval = mousepad_file_open (&file, atoi (argv[6]), atoi (argv[4]), atoi (argv[5]), atoi (argv[7]), &error);
      printf ("OPEN %d %s %d %d %d ", retval, file.encoding ? file.encoding : "-", file.write_bom, file.line_ending, file.readonly);
      puthex (file.buffer->str, file.buffer->len);
      putchar (' ');
      puterror (error);
      return 0;
    }
  file.line_ending = atoi (argv[4]);
  file.write_bom = atoi (argv[5]);
  if (strcmp (argv[8], "-"))
    {
      /* the etag of the file as it is now, or a stale one */
      if (!strcmp (argv[8], "stale"))
        file.etag = g_strdup ("1:2");
      else
        {
          gchar *c;
          gsize l;
          if (g_file_load_contents (file.location, NULL, &c, &l, &file.etag, NULL))
            g_free (c);
        }
    }
  {
    gsize len = strcmp (argv[9], "-") ? strlen (argv[9]) / 2 : 0;
    for (gsize i = 0; i < len; i++)
      {
        unsigned int b;
        sscanf (argv[9] + 2 * i, "%2x", &b);
        g_string_append_c (file.buffer, b);
      }
  }
  gboolean ok = mousepad_file_save (&file, !strcmp (argv[8], "-"), atoi (argv[6]), atoi (argv[7]), &error);
  printf ("SAVE %d %s ", ok, file.encoding ? file.encoding : "-");
  if (ok)
    puts ("ERR -");
  else
    {
      printf ("EOL - ");
      puterror (error);
    }
  return 0;
}
`.replace('GTK_RESPONSE_YES_VALUE','-8');

function buildOracle(){
	const flags=spawnSync('pkg-config',['--cflags','--libs','gio-2.0','glib-2.0'],{encoding:'utf8'});
	if(flags.status!==0)return {skip:'pkg-config gio-2.0 is not available'};
	const dir=mkdtempSync(join(tmpdir(),'mousepad-file-oracle-'));
	const glibFlags=flags.stdout.trim().split(/\s+/);
	const wasm=buildWasmGConvert(dir,glibFlags);
	if(wasm.skip){rmSync(dir,{recursive:true,force:true});return {skip:wasm.skip};}
	writeFileSync(join(dir,'oracle.c'),oracleSource);
	const cc=spawnSync('cc',['-O1','-o',join(dir,'oracle'),join(dir,'oracle.c'),...wasm.objects,...glibFlags],{encoding:'utf8'});
	if(cc.error||cc.status!==0){rmSync(dir,{recursive:true,force:true});return {skip:cc.error?'cc is not available':'oracle did not compile: '+cc.stderr};}
	return {dir,bin:join(dir,'oracle')};
}
const oracle=buildOracle();
// the binary and every fixture go when the run ends
process.on('exit',()=>{if(oracle.dir){try{chmodSync(join(oracle.dir,'work'),0o755);}catch{}rmSync(oracle.dir,{recursive:true,force:true});}});
const skip=oracle.skip?'differential oracle skipped: '+oracle.skip:false;
const isRoot=process.getuid?.()===0;

function runOracle(args){
	const r=spawnSync(oracle.bin,args.map(String),{encoding:'utf8',env:{...process.env,LC_ALL:'C.UTF-8',G_MESSAGES_DEBUG:''}});
	if(r.status!==0)throw Error('oracle failed: '+r.stderr);
	return r.stdout.trimEnd();
}

const hex=b=>b&&b.length?Buffer.from(b).toString('hex'):'-';
const errorText=e=>e?'ERR '+e.domain+' '+e.code+' '+e.message:'ERR -';

// services.fs over node:fs, with GuestFileSystem's FileInfo shape and errors
// that carry the errno name in code, plus access (W_OK)
const fs={
	readFile:async p=>new Uint8Array(await nodefs.readFile(p)),
	writeFile:async(p,d)=>nodefs.writeFile(p,d),
	stat:async p=>info(await nodefs.stat(p)),
	lstat:async p=>info(await nodefs.lstat(p),await nodefs.readlink(p).catch(()=>undefined)),
	readlink:async p=>nodefs.readlink(p),
	unlink:async p=>nodefs.unlink(p),
	rename:async(a,b)=>nodefs.rename(a,b),
	create:async(p,o)=>{const h=await nodefs.open(p,'wx',o.mode??0o666);try{if(o.bytes)await h.writeFile(o.bytes);}finally{await h.close();}},
	access:async p=>nodefs.access(p,nodefs.constants.W_OK).then(()=>true,()=>false),
	watch:()=>()=>{},
};
function info(s,target){
	const kind=s.isDirectory()?'directory':s.isFile()?'regular':s.isSymbolicLink()?'symbolic-link':'special';
	return {size:s.size,mtime:s.mtimeMs,directory:s.isDirectory(),mode:s.mode,uid:s.uid,gid:s.gid,nlink:s.nlink,kind,symlink:s.isSymbolicLink(),symlinkTarget:target,readonly:!(s.mode&0o222)};
}
const settings=(addLastEol,makeBackup)=>({getBoolean:k=>k==='add-last-end-of-line'?addLastEol:k==='make-backup'?makeBackup:false,getUint:k=>k==='autosave-timer'?0:500,getString:()=>'UTF-8'});
const quiet={warning(){},message(){},critical(){}};

// one fixture directory reused by both sides, so messages carry the same path
const work=oracle.dir?join(oracle.dir,'work'):null;
function reset(setup){
	if(existsSync(work)){chmodSync(work,0o755);rmSync(work,{recursive:true,force:true});}
	mkdirSync(work);
	setup(work);
}

async function tsOpen(path,charset,ignoreBom,makeValid,mustExist,confirm){
	const buffer=new mf.MousepadStringBuffer();
	const file=mf.mousepad_file_new(buffer,{fs,settings:settings(false,false),log:quiet,confirmEncoding:()=>confirm});
	try{
		file.location=mf.MousepadGFile.newForPath(path);
		file.encoding=charset==='-'?enc.MOUSEPAD_ENCODING_NONE:enc.mousepad_encoding_find(charset);
		const error={value:null};
		const retval=await mf.mousepad_file_open(file,0,0,!!mustExist,!!ignoreBom,!!makeValid,error);
		return 'OPEN '+retval+' '+(enc.mousepad_encoding_get_charset(file.encoding)??'-')+' '+(+file.write_bom)+' '+file.line_ending+' '+(+file.readonly)+' '+hex(new TextEncoder().encode(buffer.text))+' '+errorText(error.value);
	}finally{mf.mousepad_file_finalize(file);}
}

async function tsSave(path,charset,eol,bom,addLastEol,makeBackup,etag,textHex){
	const buffer=new mf.MousepadStringBuffer();
	buffer.text=textHex==='-'?'':Buffer.from(textHex,'hex').toString('utf8');
	const file=mf.mousepad_file_new(buffer,{fs,settings:settings(!!addLastEol,!!makeBackup),log:quiet});
	try{
		file.location=mf.MousepadGFile.newForPath(path);
		if(etag==='stale')file.etag='1:2';
		else if(etag==='current'){
			// the etag mousepad_file_open records, on a throwaway file object
			const probe=mf.mousepad_file_new(new mf.MousepadStringBuffer(),{fs,log:quiet});
			probe.location=file.location;
			await mf.mousepad_file_open(probe,0,0,false,true,true,null);
			file.etag=probe.etag;
			mf.mousepad_file_finalize(probe);
		}
		file.encoding=charset==='-'?enc.MOUSEPAD_ENCODING_NONE:enc.mousepad_encoding_find(charset);
		file.line_ending=eol;
		file.write_bom=!!bom;
		const before=buffer.text;
		const error={value:null};
		const ok=await mf.mousepad_file_save(file,etag==='-',error);
		const added=buffer.text.slice(before.length);
		return 'EOL '+hex(new TextEncoder().encode(added))+' SAVE '+(+ok)+' '+(enc.mousepad_encoding_get_charset(file.encoding)??'-')+' '+errorText(error.value);
	}finally{mf.mousepad_file_finalize(file);}
}

// what the disk looks like after a save
function snapshot(path){
	const out={};
	for(const p of [path,path+'~']){
		try{const l=lstatSync(p);out[p.endsWith('~')?'backup':'file']={bytes:hex(readFileSync(p)),mode:(statSync(p).mode&0o7777).toString(8),symlink:l.isSymbolicLink()};}
		catch{out[p.endsWith('~')?'backup':'file']=null;}
	}
	return out;
}

const b=(...parts)=>Buffer.concat(parts.map(p=>typeof p==='string'?Buffer.from(p,'latin1'):Buffer.from(p)));
// fixtures: [name, bytes or setup, charset, ignore_bom, make_valid, must_exist, confirm]
const openCases=[
	['UTF-8',b('hello\nw\xc3\xb6rld\n'),'UTF-8'],
	['UTF-8 with BOM',b([0xef,0xbb,0xbf],'caf\xc3\xa9\n'),'UTF-8'],
	['UTF-16LE with BOM',b([0xff,0xfe],Buffer.from('a\u00e9\u20ac\r\nb','utf16le')),'UTF-8'],
	['UTF-16BE with BOM',b([0xfe,0xff],Buffer.from('a\u00e9\u20ac\nb','utf16le').swap16()),'UTF-8'],
	['UTF-32LE with BOM',b([0xff,0xfe,0,0],[0x41,0,0,0,0x0a,0,0,0,0x00,0xf6,0x01,0x00]),'UTF-8'],
	['UTF-32BE with BOM',b([0,0,0xfe,0xff],[0,0,0,0x42]),'UTF-8'],
	['UTF-7 with BOM',b('+/v8-Hi +AOk-\n'),'UTF-8'],
	['UTF-16LE odd length',b([0xff,0xfe,0x41,0x00,0x42]),'UTF-8'],
	['ISO-8859-1',b('caf\xe9 \xff\n'),'ISO-8859-1'],
	['ISO-8859-15',b('\xa4 \xbd\n'),'ISO-8859-15'],
	['WINDOWS-1252',b('\x80 \x93q\x94\n'),'WINDOWS-1252'],
	['WINDOWS-1252 undefined 0x81',b('a\x81b'),'WINDOWS-1252'],
	['KOI8-R',b('\xf0\xd2\xc9\xd7\xc5\xd4\n'),'KOI8R'],
	['CR LF',b('one\r\ntwo\r\n'),'UTF-8'],
	['CR',b('one\rtwo\r'),'UTF-8'],
	['mixed endings, CR LF first',b('a\r\nb\nc\rd'),'UTF-8'],
	['mixed endings, LF first',b('a\nb\r\nc\rd'),'UTF-8'],
	['mixed endings, CR first',b('a\rb\r\nc\n'),'UTF-8'],
	['CR at the end after a BOM',b([0xef,0xbb,0xbf],'a\r'),'UTF-8'],
	['no final newline',b('last line'),'UTF-8'],
	['invalid bytes',b('ok\xff\xfe\xc3(\n'),'UTF-8'],
	['invalid bytes made valid',b('ok\xff\xfe\xc3(\n'),'UTF-8',0,1],
	['invalid bytes made valid, CR LF',b('ok\r\n\xff\xe2\x82\r\n'),'UTF-8',0,1],
	['NUL byte made valid',b('a\x00b\n'),'UTF-8',0,1],
	['NUL byte',b('a\x00b\n'),'UTF-8'],
	['Latin-1 bytes read as UTF-8',b('caf\xe9\n'),'UTF-8'],
	['empty file',b(''),'UTF-8'],
	['BOM only',b([0xef,0xbb,0xbf]),'UTF-8'],
	['BOM ignored',b([0xef,0xbb,0xbf],'x'),'UTF-8',1],
	['BOM against ISO-8859-1, confirmed',b([0xef,0xbb,0xbf],'x\xc3\xa9'),'ISO-8859-1',0,0,1,-8],
	['BOM against ISO-8859-1, declined',b([0xef,0xbb,0xbf],'x\xc3\xa9'),'ISO-8859-1',0,0,1,-9],
	['UTF-16 BOM with UTF-16LE chosen',b([0xff,0xfe],'a\x00'),'UTF-16LE'],
	['charset musl does not open',b('abc'),'HZ'],
	['IBM850, which musl does not open',b('caf\x82'),'IBM850'],
	['UTF-7 chosen',b('Hi +AOk-'),'UTF-7'],
	['SHIFT_JIS',b([0x82,0xa0,0x93,0xfa,0x0d,0x0a,0xb6]),'SHIFT_JIS'],
	['EUC-JP',b([0xc6,0xfc,0xcb,0xdc,0x0a,0x8e,0xb6]),'EUC-JP'],
	['ISO-2022-JP',b([0x61,0x1b,0x24,0x42,0x46,0x7c,0x1b,0x28,0x42,0x0a]),'ISO-2022-JP'],
	['GBK',b([0xc4,0xe3,0xba,0xc3,0x80,0x0a]),'GBK'],
	['GB18030 four bytes',b([0x81,0x30,0x81,0x30,0x0a]),'GB18030'],
	['BIG5 with an HKSCS pair',b([0xa4,0xa4,0x88,0x62,0x0a]),'BIG5-HKSCS'],
	['EUC-KR extension',b([0xc7,0xd1,0x81,0x41,0x0a]),'EUC-KR'],
	['SHIFT_JIS invalid, made valid',b([0x82,0xa0,0x85,0x40,0x41]),'SHIFT_JIS',0,1],
	['SHIFT_JIS truncated',b([0x41,0x82]),'SHIFT_JIS'],
	['no charset',b('abc'),'-'],
	['missing file, must exist',null,'UTF-8',0,0,1],
	['missing file, may be missing',null,'UTF-8',0,0,0],
	['directory',w=>mkdirSync(join(w,'f')),'UTF-8'],
	['read-only file',w=>{writeFileSync(join(w,'f'),'ro\n');chmodSync(join(w,'f'),0o444);},'UTF-8'],
	...(isRoot?[]:[['unreadable file',w=>{writeFileSync(join(w,'f'),'x');chmodSync(join(w,'f'),0);},'UTF-8']]),
	['symlink',w=>{writeFileSync(join(w,'t'),'via link\n');symlinkSync('t',join(w,'f'));},'UTF-8'],
	['broken symlink',w=>symlinkSync('missing',join(w,'f')),'UTF-8',0,0,1],
];

test('mousepad_file_open differential: encodings, BOMs, line endings, invalid bytes, errors',{skip},async()=>{
	const bad=[];
	for(const [name,fixture,charset,ignoreBom=0,makeValid=0,mustExist=1,confirm=-9] of openCases){
		const setup=w=>{if(typeof fixture==='function')fixture(w);else if(fixture)writeFileSync(join(w,'f'),fixture);};
		const path=join(work??'','f');
		reset(setup);
		const glib=runOracle(['open',path,charset,ignoreBom,makeValid,mustExist,confirm]);
		reset(setup);
		const ts=await tsOpen(path,charset,ignoreBom,makeValid,mustExist,confirm);
		if(glib!==ts)bad.push(name+'\n  glib '+glib+'\n  ts   '+ts);
	}
	assert.equal(bad.join('\n'),'');
});

// [name, setup, charset, eol, bom, add_last_eol, make_backup, etag, text]
const existing=w=>writeFileSync(join(w,'f'),'old\n');
const saveCases=[];
for(const eol of [0,1,2])for(const add of [0,1])for(const text of ['a\nb','a\nb\n','','\n','x\r'])
	saveCases.push(['eol '+eol+' add '+add+' '+JSON.stringify(text),null,'UTF-8',eol,0,add,0,'-',text]);
saveCases.push(
	['ISO-8859-1',existing,'ISO-8859-1',0,0,0,0,'-','caf\u00e9\n'],
	['ISO-8859-1 unrepresentable euro',existing,'ISO-8859-1',0,0,0,0,'-','5 \u20ac\n'],
	['ISO-8859-15 euro',existing,'ISO-8859-15',2,0,1,0,'-','5 \u20ac'],
	['WINDOWS-1252 quotes',existing,'WINDOWS-1252',0,0,0,0,'-','\u201cq\u201d \u20ac'],
	['KOI8-R',existing,'KOI8R',1,0,1,0,'-','\u041f\u0440\u0438\u0432\u0435\u0442'],
	['WINDOWS-1258 decomposition',existing,'WINDOWS-1258',0,0,0,0,'-','Vi\u1ec7t'],
	['UTF-16LE with BOM',existing,'UTF-16LE',2,1,1,0,'-','a\u00e9\ud83d\ude00'],
	['UTF-16BE with BOM',existing,'UTF-16BE',0,1,0,0,'-','b\n'],
	['UTF-32LE with BOM',existing,'UTF-32LE',0,1,0,0,'-','c'],
	['UTF-8 with BOM',existing,'UTF-8',0,1,0,0,'-','d\n'],
	['UTF-7 with BOM becomes UTF-8',existing,'UTF-7',0,1,0,0,'-','+\u00e9'],
	['UCS-2LE astral',existing,'UCS-2LE',0,0,0,0,'-','\ud83d\ude00'],
	['charset musl does not open',existing,'HZ',0,0,0,0,'-','x'],
	['SHIFT_JIS',existing,'SHIFT_JIS',2,0,1,0,'-','あ日ｶ'],
	['SHIFT_JIS yen is irreversible',existing,'SHIFT_JIS',0,0,0,0,'-','¥'],
	['EUC-JP unrepresentable',existing,'EUC-JP',0,0,0,0,'-','é'],
	['ISO-2022-JP',existing,'ISO-2022-JP',0,0,1,0,'-','a日本b'],
	['GBK only decodes',existing,'GBK',0,0,0,0,'-','你'],
	['no charset',existing,'-',0,0,0,0,'-','x'],
	['current etag',existing,'UTF-8',0,0,0,0,'current','new\n'],
	['stale etag',existing,'UTF-8',0,0,0,0,'stale','new\n'],
	['stale etag on a new file',null,'UTF-8',0,0,0,0,'stale','new\n'],
	['backup',existing,'UTF-8',0,0,0,1,'-','new\n'],
	['backup replaces an old backup',w=>{existing(w);writeFileSync(join(w,'f~'),'older');},'UTF-8',0,0,0,1,'-','new\n'],
	['symlink kept',w=>{writeFileSync(join(w,'t'),'old');symlinkSync('t',join(w,'f'));},'UTF-8',0,0,0,0,'current','via\n'],
	['symlink with backup',w=>{writeFileSync(join(w,'t'),'old');symlinkSync('t',join(w,'f'));},'UTF-8',0,0,0,1,'-','via\n'],
	['broken symlink, etag dropped',w=>symlinkSync('t',join(w,'f')),'UTF-8',0,0,0,0,'stale','made\n'],
	['mode kept',w=>{existing(w);chmodSync(join(w,'f'),0o640);},'UTF-8',0,0,0,0,'-','m\n'],
	['directory target',w=>mkdirSync(join(w,'f')),'UTF-8',0,0,0,0,'-','x'],
	['missing directory',null,'UTF-8',0,0,0,0,'-','x','sub/f'],
	...(isRoot?[]:[
		['read-only file',w=>{existing(w);chmodSync(join(w,'f'),0o444);},'UTF-8',0,0,0,0,'-','x'],
		['read-only directory, new file',w=>chmodSync(w,0o555),'UTF-8',0,0,0,0,'-','x'],
	]),
);

test('mousepad_file_save differential: line endings, last end of line, encodings, BOMs, etags, backups, errors',{skip},async()=>{
	const bad=[];
	for(const [name,setup,charset,eol,bom,add,backup,etag,text,rel='f'] of saveCases){
		const path=join(work??'',rel);
		const textHex=hex(new TextEncoder().encode(text));
		reset(w=>setup?.(w));
		const g=runOracle(['save',path,charset,eol,bom,add,backup,etag,textHex]);
		// the oracle prints EOL before SAVE only on success; put both in one order
		const glib=(/^EOL (\S+) SAVE/.test(g)?g:g.replace(/^SAVE (\S+) (\S+) EOL - /,'EOL - SAVE $1 $2 ')).replace(/^(EOL \S+ )(SAVE \S+ \S+ )ERR -$/,'$1$2ERR -');
		const glibDisk=snapshot(path);
		reset(w=>setup?.(w));
		const ts=await tsSave(path,charset,eol,bom,add,backup,etag,textHex);
		const tsDisk=snapshot(path);
		if(glib!==ts||JSON.stringify(glibDisk)!==JSON.stringify(tsDisk))bad.push(name+'\n  glib '+glib+' '+JSON.stringify(glibDisk)+'\n  ts   '+ts+' '+JSON.stringify(tsDisk));
	}
	assert.equal(bad.join('\n'),'');
});

test('CJK charsets: GBK opens, and saving in it fails like the wasm build',{skip},async()=>{
	reset(w=>writeFileSync(join(w,'f'),Buffer.from([0x61,0xc4,0xe3])));
	const path=join(work,'f');
	assert.equal(runOracle(['open',path,'GBK',0,0,1,-9]),'OPEN 0 GBK 0 0 0 61e4bda0 ERR -');
	assert.equal(await tsOpen(path,'GBK',0,0,1,-9),'OPEN 0 GBK 0 0 0 61e4bda0 ERR -');
	assert.equal(await tsSave(path,'GBK',0,0,0,0,'-','78'),'EOL - SAVE 0 GBK ERR g_convert_error 0 Conversion from character set \u201cUTF-8\u201d to \u201cGBK\u201d is not supported');
	assert.deepEqual([...readFileSync(path)],[0x61,0xc4,0xe3]);
});

test('errno to GIOErrorEnum and strerror match GLib',{skip},()=>{
	const names=Object.keys(mf.mousepadFileErrnoTable).filter(n=>osConstants.errno[n]!==undefined);
	const lines=runOracle(['errno',...names.map(n=>osConstants.errno[n])]).split('\n');
	assert.deepEqual(names.map(n=>mf.mousepadFileErrnoTable[n].join(' ')),lines);
});

test('g_filename_to_uri escaping matches GLib',{skip},()=>{
	for(const path of ['/home/u/a b.txt','/x/!$&\'()*+,-.:=@_~;?#[]%','/caf\u00e9/\u20ac','/"<>\\^`{|}'])
		assert.equal(mf.MousepadGFile.newForPath(path).uri,runOracle(['uri',path]),path);
	assert.equal(mf.MousepadGFile.newForUri('file:///caf%C3%A9/a%20b').path,'/caf\u00e9/a b');
});

test('autosave location: user data dir, Mousepad, first free id',()=>{
	const first=mf.mousepad_history_autosave_get_location('/home/u/.local/share/',[0,1]);
	assert.equal(first.path,'/home/u/.local/share/Mousepad/autosave-2');
	assert.equal(mf.mousepad_history_autosave_get_location('/d',[4]).path,'/d/Mousepad/autosave-3');
	assert.equal(mf.mousepad_history_autosave_get_location('/d',[4]).path,'/d/Mousepad/autosave-5');
});

test('autosave writes the prepared contents after autosave-timer and removes them on save',async()=>{
	const files=new Map();
	const memfs={
		readFile:async p=>{if(!files.has(p))throw Object.assign(Error('ENOENT'),{code:'ENOENT'});return files.get(p);},
		writeFile:async(p,d)=>{files.set(p,Uint8Array.from(d));},
		stat:async p=>{if(!files.has(p))throw Object.assign(Error('ENOENT'),{code:'ENOENT'});return {size:files.get(p).length,mtime:1,directory:false,kind:'regular',mode:0o100644};},
		unlink:async p=>{if(!files.delete(p))throw Object.assign(Error('ENOENT'),{code:'ENOENT'});},
		rename:async()=>{},watch:()=>()=>{},
	};
	let holds=0;
	const buffer=new mf.MousepadStringBuffer();
	const file=mf.mousepad_file_new(buffer,{fs:memfs,userDataDir:'/u',settings:{getBoolean:()=>false,getUint:k=>k==='autosave-timer'?0.01:500,getString:()=>'UTF-8'},application:{hold:()=>holds++,release:()=>holds--},log:quiet});
	file.line_ending=mf.MOUSEPAD_EOL_DOS;
	mf.mousepad_file_autosave_init(file);
	assert.ok(mf.mousepad_file_autosave_location_is_set(file));
	const uri=mf.mousepad_file_autosave_get_uri(file);
	assert.match(uri,/^file:\/\/\/u\/Mousepad\/autosave-\d+$/);
	buffer.insert(buffer.getEndIter(),'a\nb');
	buffer.setModified(true);
	await new Promise(r=>setTimeout(r,60));
	const path=mf.MousepadGFile.newForUri(uri).path;
	assert.equal(hex(files.get(path)),hex(Buffer.from('a\r\nb')));
	buffer.setModified(false);
	await new Promise(r=>setTimeout(r,10));
	assert.equal(files.has(path),false);
	assert.equal(holds,0);
	mf.mousepad_file_finalize(file);
});

test('saved state: undoing back to the saved text clears modified after 100 ms',async()=>{
	const buffer=new mf.MousepadStringBuffer();
	const file=mf.mousepad_file_new(buffer,{fs:{watch:()=>()=>{}},log:quiet});
	file.location=mf.MousepadGFile.newForPath('/x');
	buffer.insert(buffer.getStartIter(),'abc');
	buffer.setModified(true);
	buffer.setModified(false);
	assert.equal(file.saved_state.text,'abc');
	buffer.insert(buffer.getEndIter(),'d');
	buffer.setModified(true);
	buffer.delete({offset:3},{offset:4});
	await new Promise(r=>setTimeout(r,130));
	assert.equal(buffer.getModified(),false);
	// a line ending change is an unbuffered modification the text cannot undo
	mf.mousepad_file_set_line_ending(file,mf.MOUSEPAD_EOL_DOS);
	await new Promise(r=>setTimeout(r,130));
	assert.equal(buffer.getModified(),true);
	mf.mousepad_file_finalize(file);
});

test('loadFile and saveFile keep the format of the loaded file and add no newline',{skip},async()=>{
	reset(w=>writeFileSync(join(w,'f'),b([0xff,0xfe],Buffer.from('x\r\ny','utf16le'))));
	const path=join(work,'f');
	assert.equal(await mf.loadFile(fs,path),'x\ny');
	await mf.saveFile(fs,path,'x\ny\nz');
	assert.equal(hex(readFileSync(path)),hex(b([0xff,0xfe],Buffer.from('x\r\ny\r\nz','utf16le'))));
	writeFileSync(join(work,'g'),'plain');
	await mf.saveFile(fs,join(work,'g'),'no newline');
	assert.equal(readFileSync(join(work,'g'),'utf8'),'no newline');
	writeFileSync(join(work,'h'),b('caf\xe9'));
	await assert.rejects(mf.loadFile(fs,join(work,'h')),{message:'Invalid byte sequence in conversion input',gioDomain:'g_convert_error',gioCode:1});
	await assert.rejects(mf.loadFile(fs,join(work,'missing')),{message:'Error opening file '+join(work,'missing')+': No such file or directory',gioCode:1});
});
