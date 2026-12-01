// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-encoding.c, and g_convert over
// the musl iconv of mousepad-iconv.ts, differential against the g_convert of
// mousepad.wasm built for the host (tests/wasm-g-convert.mjs).
// Run: node --test src/xfce/mousepad/mousepad-encoding.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MUSL_SRC,buildWasmGConvert,wasmGConvertDecl} from './tests/wasm-g-convert.mjs';

// the ports use extensionless imports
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
const enc=await import('./mousepad-encoding.ts');
const iconvPort=await import('./mousepad-iconv.ts');

// the oracle: the wasm build's g_convert, and read_bom/write_bom copied from
// mousepad-encoding.c with the MousepadEncoding enum copied from the header
const oracleSource=String.raw`
#include <glib.h>
#include <stdio.h>
#include <string.h>
`+wasmGConvertDecl+String.raw`
typedef enum
{
  MOUSEPAD_ENCODING_NONE,
  MOUSEPAD_ENCODING_ASCII,
  MOUSEPAD_ENCODING_ISO_8859_1, MOUSEPAD_ENCODING_ISO_8859_2, MOUSEPAD_ENCODING_ISO_8859_3,
  MOUSEPAD_ENCODING_ISO_8859_4, MOUSEPAD_ENCODING_ISO_8859_5, MOUSEPAD_ENCODING_ISO_8859_6,
  MOUSEPAD_ENCODING_ISO_8859_7, MOUSEPAD_ENCODING_ISO_8859_8, MOUSEPAD_ENCODING_ISO_8859_8_I,
  MOUSEPAD_ENCODING_ISO_8859_9, MOUSEPAD_ENCODING_ISO_8859_10, MOUSEPAD_ENCODING_ISO_8859_13,
  MOUSEPAD_ENCODING_ISO_8859_14, MOUSEPAD_ENCODING_ISO_8859_15, MOUSEPAD_ENCODING_ISO_8859_16,
  MOUSEPAD_ENCODING_UTF_7, MOUSEPAD_ENCODING_UTF_8, MOUSEPAD_ENCODING_UTF_16LE, MOUSEPAD_ENCODING_UTF_16BE,
  MOUSEPAD_ENCODING_UCS_2LE, MOUSEPAD_ENCODING_UCS_2BE, MOUSEPAD_ENCODING_UTF_32LE, MOUSEPAD_ENCODING_UTF_32BE,
  MOUSEPAD_ENCODING_ARMSCII_8, MOUSEPAD_ENCODING_BIG5, MOUSEPAD_ENCODING_BIG5_HKSCS, MOUSEPAD_ENCODING_CP_866,
  MOUSEPAD_ENCODING_EUC_JP, MOUSEPAD_ENCODING_EUC_KR, MOUSEPAD_ENCODING_EUC_TW,
  MOUSEPAD_ENCODING_GB18030, MOUSEPAD_ENCODING_GB2312, MOUSEPAD_ENCODING_GBK, MOUSEPAD_ENCODING_GEOSTD8, MOUSEPAD_ENCODING_HZ,
  MOUSEPAD_ENCODING_IBM_850, MOUSEPAD_ENCODING_IBM_852, MOUSEPAD_ENCODING_IBM_855, MOUSEPAD_ENCODING_IBM_857,
  MOUSEPAD_ENCODING_IBM_862, MOUSEPAD_ENCODING_IBM_864,
  MOUSEPAD_ENCODING_ISO_2022_JP, MOUSEPAD_ENCODING_ISO_2022_KR, MOUSEPAD_ENCODING_ISO_IR_111, MOUSEPAD_ENCODING_JOHAB,
  MOUSEPAD_ENCODING_KOI8_R, MOUSEPAD_ENCODING_KOI8_U,
  MOUSEPAD_ENCODING_SHIFT_JIS, MOUSEPAD_ENCODING_TCVN, MOUSEPAD_ENCODING_TIS_620, MOUSEPAD_ENCODING_UHC, MOUSEPAD_ENCODING_VISCII,
  MOUSEPAD_ENCODING_WINDOWS_1250, MOUSEPAD_ENCODING_WINDOWS_1251, MOUSEPAD_ENCODING_WINDOWS_1252, MOUSEPAD_ENCODING_WINDOWS_1253,
  MOUSEPAD_ENCODING_WINDOWS_1254, MOUSEPAD_ENCODING_WINDOWS_1255, MOUSEPAD_ENCODING_WINDOWS_1256, MOUSEPAD_ENCODING_WINDOWS_1257,
  MOUSEPAD_ENCODING_WINDOWS_1258,
  MOUSEPAD_N_ENCODINGS
} MousepadEncoding;

static MousepadEncoding
mousepad_encoding_read_bom (const gchar *contents, gsize length, gsize *bom_length)
{
  const guchar *bom = (const guchar *) contents;
  MousepadEncoding encoding = MOUSEPAD_ENCODING_NONE;
  gsize bytes = 0;
  g_return_val_if_fail (contents != NULL && length > 0, MOUSEPAD_ENCODING_NONE);
  switch (bom[0])
    {
    case 0x2b:
      if (length >= 4 && (bom[1] == 0x2f && bom[2] == 0x76) && (bom[3] == 0x38 || bom[3] == 0x39 || bom[3] == 0x2b || bom[3] == 0x2f))
        { bytes = 4; encoding = MOUSEPAD_ENCODING_UTF_7; }
      break;
    case 0xef:
      if (length >= 3 && bom[1] == 0xbb && bom[2] == 0xbf)
        { bytes = 3; encoding = MOUSEPAD_ENCODING_UTF_8; }
      break;
    case 0xfe:
      if (length >= 2 && bom[1] == 0xff)
        { bytes = 2; encoding = MOUSEPAD_ENCODING_UTF_16BE; }
      break;
    case 0xff:
      if (length >= 4 && bom[1] == 0xfe && bom[2] == 0x00 && bom[3] == 0x00)
        { bytes = 4; encoding = MOUSEPAD_ENCODING_UTF_32LE; }
      else if (length >= 2 && bom[1] == 0xfe)
        { bytes = 2; encoding = MOUSEPAD_ENCODING_UTF_16LE; }
      break;
    case 0x00:
      if (length >= 4 && bom[1] == 0x00 && bom[2] == 0xfe && bom[3] == 0xff)
        { bytes = 4; encoding = MOUSEPAD_ENCODING_UTF_32BE; }
      break;
    }
  if (bom_length != NULL)
    *bom_length = bytes;
  return encoding;
}

static void
mousepad_encoding_write_bom (MousepadEncoding *encoding, gsize *length, gchar **contents)
{
  guchar bom[4];
  gsize bytes = 0, n;
  switch (*encoding)
    {
    case MOUSEPAD_ENCODING_UTF_7:
    case MOUSEPAD_ENCODING_UTF_8:
      *encoding = MOUSEPAD_ENCODING_UTF_8;
      bom[0] = 0xef; bom[1] = 0xbb; bom[2] = 0xbf; bytes = 3; break;
    case MOUSEPAD_ENCODING_UTF_16BE: bom[0] = 0xfe; bom[1] = 0xff; bytes = 2; break;
    case MOUSEPAD_ENCODING_UTF_16LE: bom[0] = 0xff; bom[1] = 0xfe; bytes = 2; break;
    case MOUSEPAD_ENCODING_UTF_32BE: bom[0] = 0x00; bom[1] = 0x00; bom[2] = 0xfe; bom[3] = 0xff; bytes = 4; break;
    case MOUSEPAD_ENCODING_UTF_32LE: bom[0] = 0xff; bom[1] = 0xfe; bom[2] = 0x00; bom[3] = 0x00; bytes = 4; break;
    default: return;
    }
  if (G_LIKELY (bytes > 0))
    {
      *contents = g_renew (gchar, *contents, *length + bytes + 1);
      memmove (*contents + bytes, *contents, *length + 1);
      for (n = 0; n < bytes; n++)
        (*contents)[n] = bom[n];
      *length += bytes;
    }
}

static guchar *
unhex (const char *hex, gsize *len)
{
  gsize n = strcmp (hex, "-") == 0 ? 0 : strlen (hex) / 2;
  guchar *buf = g_malloc (n + 1);
  for (gsize i = 0; i < n; i++)
    sscanf (hex + 2 * i, "%2hhx", &buf[i]);
  buf[n] = 0;
  *len = n;
  return buf;
}

static void
puthex (const guchar *buf, gsize len)
{
  if (len == 0)
    fputs ("-", stdout);
  for (gsize i = 0; i < len; i++)
    printf ("%02x", buf[i]);
}

int
main (void)
{
  char *line = NULL;
  size_t cap = 0;
  while (getline (&line, &cap, stdin) > 0)
    {
      gchar **f;
      gsize len;
      guchar *buf;
      line[strcspn (line, "\n")] = 0;
      f = g_strsplit (line, " ", -1);
      if (g_strcmp0 (f[0], "conv") == 0)
        {
          GError *error = NULL;
          gsize written = 0;
          gchar *out;
          buf = unhex (f[3], &len);
          out = wasm_g_convert ((const gchar *) buf, len, f[1], f[2], NULL, &written, &error);
          if (out != NULL)
            { fputs ("OK ", stdout); puthex ((guchar *) out, written); putchar ('\n'); g_free (out); }
          else
            { printf ("ERR %s %d %s\n", g_quark_to_string (error->domain), error->code, error->message); g_error_free (error); }
        }
      else if (g_strcmp0 (f[0], "bom") == 0)
        {
          gsize bom_length = 99;
          MousepadEncoding e;
          buf = unhex (f[1], &len);
          e = len > 0 ? mousepad_encoding_read_bom ((const gchar *) buf, len, &bom_length) : MOUSEPAD_ENCODING_NONE;
          printf ("BOM %d %d\n", e, len > 0 ? (int) bom_length : 0);
        }
      else
        {
          MousepadEncoding e = atoi (f[1]);
          gchar *contents;
          buf = unhex (f[2], &len);
          contents = (gchar *) buf;
          mousepad_encoding_write_bom (&e, &len, &contents);
          buf = (guchar *) contents;
          printf ("WBOM %d ", e); puthex (buf, len); putchar ('\n');
        }
      g_free (buf);
      g_strfreev (f);
    }
  return 0;
}
`;

// build into a fresh temp dir; null (with the reason) when no compiler or GLib
function buildOracle(){
	const flags=spawnSync('pkg-config',['--cflags','--libs','glib-2.0'],{encoding:'utf8'});
	if(flags.status!==0)return {skip:'pkg-config glib-2.0 is not available'};
	const dir=mkdtempSync(join(tmpdir(),'mousepad-encoding-oracle-'));
	const glibFlags=flags.stdout.trim().split(/\s+/);
	const wasm=buildWasmGConvert(dir,glibFlags);
	if(wasm.skip){rmSync(dir,{recursive:true,force:true});return {skip:wasm.skip};}
	writeFileSync(join(dir,'oracle.c'),oracleSource);
	const cc=spawnSync('cc',['-O1','-o',join(dir,'oracle'),join(dir,'oracle.c'),...wasm.objects,...glibFlags],{encoding:'utf8'});
	if(cc.error||cc.status!==0){rmSync(dir,{recursive:true,force:true});return {skip:cc.error?'cc is not available':'oracle did not compile: '+cc.stderr};}
	return {dir,bin:join(dir,'oracle')};
}
const oracle=buildOracle();
// the binary goes as soon as the tests are done with it
process.on('exit',()=>{if(oracle.dir)rmSync(oracle.dir,{recursive:true,force:true});});
const skip=oracle.skip?'differential oracle skipped: '+oracle.skip:false;

function run(lines){
	const r=spawnSync(oracle.bin,{input:lines.join('\n')+'\n',encoding:'utf8',maxBuffer:1<<30,env:{...process.env,LC_ALL:'C.UTF-8'}});
	if(r.status!==0)throw Error('oracle failed: '+r.stderr);
	const out=r.stdout.split('\n');out.pop();
	assert.equal(out.length,lines.length);
	return out;
}
const hex=b=>b.length?Buffer.from(b).toString('hex'):'-';
const unhex=h=>h==='-'?new Uint8Array():Uint8Array.from(Buffer.from(h,'hex'));
const utf8=cps=>new TextEncoder().encode(String.fromCodePoint(...cps));

// the TS side of one "conv" line, in the oracle's output format
function convert(to,from,bytes){
	const error={value:null};
	const out=enc.g_convert(bytes,bytes.length,to,from,null,null,error);
	return out?'OK '+hex(out):'ERR '+error.value.domain+' '+error.value.code+' '+error.value.message;
}
// compare a batch of conversions; report the first ten mismatches with their input
function differential(cases){
	const expected=run(cases.map(([to,from,bytes])=>'conv '+to+' '+from+' '+hex(bytes)));
	const bad=[];
	cases.forEach(([to,from,bytes],i)=>{const got=convert(to,from,bytes);if(got!==expected[i]&&bad.length<10)bad.push(from+'->'+to+' '+hex(bytes)+': glib '+expected[i]+' / ts '+got);});
	assert.deepEqual(bad,[]);
	return cases.length;
}

// deterministic xorshift so failures reproduce
function rng(seed){let s=seed>>>0||1;return ()=>{s^=s<<13;s>>>=0;s^=s>>17;s^=s<<5;s>>>=0;return s/4294967296;};}


test('encoding table: upstream order, charsets and labels',()=>{
	assert.equal(enc.encoding_infos.length,enc.MOUSEPAD_N_ENCODINGS);
	assert.deepEqual(enc.encoding_infos.slice(0,4).map(i=>[i.charset,i.name]),[[null,null],['ANSI_X3.4-1968','US-ASCII'],['ISO-8859-14','Celtic'],['ISO-8859-7','Greek']]);
	assert.deepEqual(enc.encoding_infos.slice(-4).map(i=>[i.charset,i.name]),[['EUC-KR','Korean'],['ISO-2022-KR','Korean'],['JOHAB','Korean'],['UHC','Korean']]);
	// every enum value appears exactly once
	assert.deepEqual([...new Set(enc.encoding_infos.map(i=>i.encoding))].sort((a,b)=>a-b),[...Array(enc.MOUSEPAD_N_ENCODINGS).keys()]);
	assert.equal(enc.mousepad_encoding_get_charset(enc.MOUSEPAD_ENCODING_GEOSTD8),'GEORGIAN-ACADEMY');
	assert.equal(enc.mousepad_encoding_get_charset(enc.MOUSEPAD_N_ENCODINGS),null);
	assert.equal(enc.mousepad_encoding_get_name(enc.MOUSEPAD_ENCODING_ISO_8859_8),'Hebrew Visual');
	assert.equal(enc.mousepad_encoding_get_name(enc.MOUSEPAD_ENCODING_NONE),null);
});

test('find: ASCII case folding only, null finds NONE',()=>{
	assert.equal(enc.mousepad_encoding_find('koi8r'),enc.MOUSEPAD_ENCODING_KOI8_R);
	assert.equal(enc.mousepad_encoding_find('Shift_JIS'),enc.MOUSEPAD_ENCODING_SHIFT_JIS);
	assert.equal(enc.mousepad_encoding_find('KOI8-R'),enc.MOUSEPAD_ENCODING_NONE);
	assert.equal(enc.mousepad_encoding_find(null),enc.MOUSEPAD_ENCODING_NONE);
	assert.equal(enc.mousepad_encoding_find('\u0131so-8859-1'),enc.MOUSEPAD_ENCODING_NONE);
});

test('get_default: setting value, falling back to UTF-8 with the upstream warning',()=>{
	const warnings=[];
	assert.equal(enc.mousepad_encoding_get_default('iso-8859-15',w=>warnings.push(w)),enc.MOUSEPAD_ENCODING_ISO_8859_15);
	assert.equal(enc.mousepad_encoding_get_default('latin1',w=>warnings.push(w)),enc.MOUSEPAD_ENCODING_UTF_8);
	assert.deepEqual(warnings,['Invalid encoding \'latin1\': falling back to default UTF-8']);
	assert.equal(enc.mousepad_encoding_get_system(),enc.MOUSEPAD_ENCODING_UTF_8);
});

test('read_bom and write_bom against the upstream C',{skip},()=>{
	const inputs=['-','2b2f7638','2b2f7639','2b2f762b','2b2f762f','2b2f7630','2b2f76','efbbbf','efbbbf41','efbb','feff','fe','fffe','fffe0000','fffe00','fffe0041','0000feff','0000fe','00','41'];
	const r=rng(7);
	for(let i=0;i<200;i++)inputs.push(hex(Array.from({length:1+Math.floor(r()*5)},()=>[0,0x2b,0x2f,0x76,0x38,0xef,0xbb,0xbf,0xfe,0xff][Math.floor(r()*10)])));
	const expected=run(inputs.map(h=>'bom '+h));
	const errors=console.error;console.error=()=>{};
	try{
		inputs.forEach((h,i)=>{const b=enc.mousepad_encoding_read_bom(unhex(h));assert.equal('BOM '+b.encoding+' '+b.bom_length,expected[i],h);});
	}finally{console.error=errors;}
	const writes=[];
	for(let e=0;e<enc.MOUSEPAD_N_ENCODINGS;e++)for(const h of ['-','41','e282ac'])writes.push([e,h]);
	const wexpected=run(writes.map(([e,h])=>'wbom '+e+' '+h));
	writes.forEach(([e,h],i)=>{const w=enc.mousepad_encoding_write_bom(e,unhex(h));assert.equal('WBOM '+w.encoding+' '+hex(w.contents),wexpected[i]);});
});


// what musl iconv_open answers for the charsets of the encoding table
const charsets=enc.encoding_infos.map(i=>i.charset).filter(Boolean);
const noConversion=['ANSI_X3.4-1968','IBM850','IBM852','IBM855','ISO-IR-111','IBM864','IBM862','ISO-8859-8-I','ARMSCII-8','GEORGIAN-ACADEMY','IBM857','TCVN','VISCII','UTF-7','HZ','EUC-TW','ISO-2022-KR','JOHAB','UHC'];
const decodeOnly=['GB18030','GB2312','GBK','BIG5','BIG5-HKSCS','EUC-KR'];
const cjk=['EUC-JP','ISO-2022-JP','SHIFT_JIS',...decodeOnly];
const unicode=['UTF-8','UTF-16LE','UTF-16BE','UCS-2LE','UCS-2BE','UTF-32LE','UTF-32BE'];
const singleByte=charsets.filter(c=>!noConversion.includes(c)&&!cjk.includes(c)&&!unicode.includes(c));

test('the iconv tables are the musl headers of the Emscripten sysroot',{skip:existsSync(join(MUSL_SRC,'locale/iconv.c'))?false:'musl sources not found at '+MUSL_SRC},()=>{
	const t=iconvPort.mousepad_iconv_tables();
	const numbers=name=>readFileSync(join(MUSL_SRC,'locale',name),'utf8').split(/[^0-9]+/).filter(s=>s!=='').map(Number);
	for(const [name,header] of [['legacy_chars','legacychars.h'],['jis0208','jis0208.h'],['gb18030','gb18030.h'],['big5','big5.h'],['hkscs','hkscs.h'],['ksc','ksc.h'],['rev_jis','revjis.h']])
		assert.deepEqual([...t[name]],numbers(header),name);
	// the charmaps names, in order: the first entry, codepages.h's first and last
	const text=Buffer.from(t.charmaps).toString('latin1');
	assert.ok(text.startsWith('utf8\0char\0\0È'));
	assert.ok(text.includes('iso88591\0latin1\0\0@'));
	assert.ok(text.includes('ibm1047\0cp1047\0\0\u0001'));
	assert.equal(t.charmaps.at(-1),0);
});

test('iconv_open: which charsets of the encoding table convert in the wasm build',()=>{
	assert.deepEqual(charsets.filter(c=>!enc.g_convert_supported('UTF-8',c)),noConversion);
	assert.deepEqual(charsets.filter(c=>enc.g_convert_supported('UTF-8',c)&&!enc.g_convert_supported(c,'UTF-8')),decodeOnly);
	// musl compares names ignoring case and punctuation
	assert.ok(enc.g_convert_supported('utf_8','Latin-1'));
	assert.ok(enc.g_convert_supported('UTF-8','shift-jis'));
	assert.ok(!enc.g_convert_supported('UTF-8','x-unknown'));
});

test('unsupported and decode-only charsets fail like iconv_open EINVAL',{skip},()=>{
	const cases=[];
	for(const cs of [...noConversion,'x-unknown'])cases.push(['UTF-8',cs,Uint8Array.of(0x41)],[cs,'UTF-8',Uint8Array.of(0x41)]);
	for(const cs of decodeOnly)cases.push([cs,'UTF-8',Uint8Array.of(0x41)]);
	assert.equal(differential(cases),noConversion.length*2+2+decodeOnly.length);
	assert.equal(convert('GBK','UTF-8',Uint8Array.of(0x41)),'ERR g_convert_error 0 Conversion from character set \u201cUTF-8\u201d to \u201cGBK\u201d is not supported');
	assert.equal(convert('UTF-8','UTF-7',Uint8Array.of(0x41)),'ERR g_convert_error 0 Conversion from character set \u201cUTF-7\u201d to \u201cUTF-8\u201d is not supported');
});

test('single-byte decoders: every byte of every charset',{skip},()=>{
	const cases=[];
	for(const cs of singleByte)for(let b=0;b<256;b++)cases.push(['UTF-8',cs,Uint8Array.of(b)]);
	assert.equal(differential(cases),singleByte.length*256);
	assert.ok(singleByte.length>=25);
});

test('single-byte encoders: U+0000 to U+2FFF, U+F900 to U+FFFF and astral samples',{skip},()=>{
	const cps=[];
	for(let c=0;c<0x3000;c++)if(c<0xd800||c>0xdfff)cps.push(c);
	for(let c=0xf900;c<0x10000;c++)cps.push(c);
	cps.push(0xe0000,0xe0001,0xe0020,0x1f600,0x10ffff,0x10000);
	let n=0;
	for(const cs of singleByte)n+=differential(cps.map(c=>[cs,'UTF-8',utf8([c])]));
	assert.ok(n>singleByte.length*12000);
});

test('CJK decoders: every two-byte sequence, GB18030 four-byte and ISO-2022-JP samples',{skip},()=>{
	let n=0;
	for(const cs of ['EUC-JP','SHIFT_JIS','GB18030','GB2312','GBK','BIG5','EUC-KR']){
		const cases=[];
		for(let a=0x80;a<0x100;a++)for(let b=0;b<0x100;b++)cases.push(['UTF-8',cs,Uint8Array.of(a,b)]);
		// single bytes, truncated sequences
		for(let a=0;a<0x100;a++)cases.push(['UTF-8',cs,Uint8Array.of(a)]);
		n+=differential(cases);
	}
	const r=rng(18030),cases=[];
	for(let i=0;i<1500;i++)cases.push(['UTF-8','GB18030',Uint8Array.of(0x81+Math.floor(r()*126),0x30+Math.floor(r()*10),0x81+Math.floor(r()*126),0x30+Math.floor(r()*10))]);
	cases.push(['UTF-8','GB18030',Uint8Array.of(0x81,0x30,0x81)],['UTF-8','GB18030',Uint8Array.of(0x81,0x30,0x7f,0x30)],['UTF-8','GB18030',Uint8Array.of(0x84,0x31,0xa4,0x39)],['UTF-8','GB18030',Uint8Array.of(0x90,0x30,0x81,0x30)]);
	// ISO-2022-JP: escapes into every state, valid and invalid bytes after them
	const escapes=[[0x1b,0x28,0x42],[0x1b,0x28,0x4a],[0x1b,0x28,0x49],[0x1b,0x24,0x40],[0x1b,0x24,0x42],[0x1b,0x24,0x41],[0x1b,0x28],[0x1b]];
	for(let i=0;i<4000;i++){
		const bytes=[];
		for(let k=Math.floor(r()*4);k>=0;k--){
			if(r()<0.4)bytes.push(...escapes[Math.floor(r()*escapes.length)]);
			for(let j=Math.floor(r()*4);j>0;j--)bytes.push(r()<0.9?0x21+Math.floor(r()*0x5e):[0x0a,0x80,0x20,0x7f,0x5c,0x7e][Math.floor(r()*6)]);
		}
		cases.push(['UTF-8','ISO-2022-JP',Uint8Array.from(bytes)]);
	}
	// text longer than its bytes: the output buffer grows mid conversion
	for(let i=0;i<300;i++)cases.push(['UTF-8',['SHIFT_JIS','EUC-JP','GBK','BIG5','EUC-KR'][i%5],Uint8Array.from({length:2+Math.floor(r()*60)},()=>r()<0.2?0x20+Math.floor(r()*0x5f):0xa1+Math.floor(r()*0x50))]);
	n+=differential(cases);
	assert.ok(n>7*33000);
});

test('CJK encoders: SHIFT_JIS, EUC-JP and ISO-2022-JP over the BMP, and growing output',{skip},()=>{
	const cps=[];
	for(let c=0;c<0x10000;c++)if(c<0xd800||c>0xdfff)cps.push(c);
	cps.push(0x1f600,0x10ffff);
	let n=0;
	for(const cs of ['SHIFT_JIS','EUC-JP','ISO-2022-JP'])n+=differential(cps.map(c=>[cs,'UTF-8',utf8([c])]));
	// several characters per conversion: ISO-2022-JP writes up to eight bytes
	// for three, so the output buffer grows, and a '*' substituted before the
	// growth is not counted in the call that finishes
	const r=rng(2022),cases=[];
	const pick=()=>{const p=r();return p<0.3?0x20+Math.floor(r()*0x5f):p<0.6?0x3041+Math.floor(r()*0x56):p<0.75?0x4e00+Math.floor(r()*0x5000):p<0.85?0xff61+Math.floor(r()*0x3f):p<0.9?[0xa5,0x203e,0x5c,0x7e][Math.floor(r()*4)]:0x80+Math.floor(r()*0x400);};
	for(const cs of ['SHIFT_JIS','EUC-JP','ISO-2022-JP'])for(let i=0;i<1500;i++)cases.push([cs,'UTF-8',utf8(Array.from({length:1+Math.floor(r()*12)},pick))]);
	n+=differential(cases);
	assert.ok(n>3*63000);
});

test('Unicode codecs: random and edge-case bytes and text',{skip},()=>{
	const r=rng(16);
	const cases=[];
	const utf8Edges=['c3','e282','e2','f09f98','c0af','e080af','eda080','f4908080','f5808080','f88080808080','80','ff','c328','e228a1','f0288cbc','4142c3','e0','e080','f0'];
	for(const h of utf8Edges)for(const to of ['ISO-8859-1','UTF-16LE','UCS-2BE','UTF-32BE','SHIFT_JIS'])cases.push([to,'UTF-8',unhex(h)]);
	for(const cs of unicode.slice(1)){
		for(let i=0;i<1500;i++){
			const len=Math.floor(r()*9);
			const pick=[0x00,0xd8,0xdc,0xdf,0xff,0xfe,0x41,0x10,0x11,0xdb];
			cases.push(['UTF-8',cs,Uint8Array.from({length:len},()=>r()<0.85?pick[Math.floor(r()*pick.length)]:Math.floor(r()*256))]);
		}
		for(let i=0;i<1500;i++){
			const len=Math.floor(r()*7);
			cases.push([cs,'UTF-8',utf8(Array.from({length:len},()=>{const p=r();if(p<0.3)return Math.floor(r()*0x80);if(p<0.7)return 0x80+Math.floor(r()*0x7f80);if(p<0.8)return 0xe000+Math.floor(r()*0x2000);if(p<0.9)return 0xe0000+Math.floor(r()*0x100);return 0x10000+Math.floor(r()*0xfffff);}))]);
		}
	}
	// conversions between two non-UTF-8 charsets
	for(let i=0;i<2000;i++){
		const pair=[['ISO-8859-15','WINDOWS-1252'],['UTF-16LE','SHIFT_JIS'],['EUC-JP','UTF-32BE'],['UCS-2LE','GBK'],['KOI8R','CP866'],['ISO-2022-JP','BIG5']][i%6];
		cases.push([pair[0],pair[1],Uint8Array.from({length:Math.floor(r()*8)},()=>Math.floor(r()*256))]);
	}
	assert.ok(differential(cases)>20000);
});

test('partial and illegal input from the UTF-16 and UTF-32 decoders',()=>{
	assert.equal(convert('UTF-8','UTF-16LE',Uint8Array.of(0x41,0x00,0x42)),'ERR g_convert_error 3 Partial character sequence at end of input');
	assert.equal(convert('UTF-8','UTF-16LE',Uint8Array.of(0x00,0xd8)),'ERR g_convert_error 3 Partial character sequence at end of input');
	assert.equal(convert('UTF-8','UTF-16BE',Uint8Array.of(0xdc,0x00)),'ERR g_convert_error 1 Invalid byte sequence in conversion input');
	assert.equal(convert('UTF-8','UTF-32LE',Uint8Array.of(0,0,0x11,0)),'ERR g_convert_error 1 Invalid byte sequence in conversion input');
	// musl writes '*' for what the target cannot hold, GLib reports it
	assert.equal(convert('ISO-8859-1','UTF-8',utf8([0x20ac])),'ERR g_convert_error 1 Unrepresentable character in conversion input');
	// and UCS-2 takes U+FFFD for astral characters without reporting anything
	assert.equal(convert('UCS-2LE','UTF-8',utf8([0x1f600])),'OK fdff');
});

// the newly supported multibyte encodings: text through them and back, and
// the decode-only ones against text known to be in them
test('round trips through every newly supported encoding',()=>{
	const conv=(to,from,bytes)=>{const e={value:null};const out=enc.g_convert(bytes,bytes.length,to,from,null,null,e);if(!out)throw Error(to+' <- '+from+': '+e.value.message);return out;};
	const text=(bytes)=>new TextDecoder().decode(bytes);
	const samples={
		'SHIFT_JIS':'Mousepad 日本語のテキスト ｶﾅ 123\n',
		'EUC-JP':'漢字とかなとカナ ﾊﾝｶｸ\n',
		'ISO-2022-JP':'abc 日本 ｶ xyz\n',
	};
	for(const [cs,s] of Object.entries(samples)){
		const encoded=conv(cs,'UTF-8',new TextEncoder().encode(s));
		assert.equal(text(conv('UTF-8',cs,encoded)),s,cs);
		// the browser's decoder agrees, except that musl wraps every JIS X 0208
		// character of ISO-2022-JP in its own ESC $ B ... ESC ( B, and WHATWG
		// decoders read an escape right after ESC ( B as an error
		if(cs!=='ISO-2022-JP')assert.equal(new TextDecoder(cs.toLowerCase().replace('_','-')).decode(encoded),s,cs+' TextDecoder');
	}
	assert.equal(Buffer.from(conv('ISO-2022-JP','UTF-8',new TextEncoder().encode('日本'))).toString('hex'),'1b2442467c1b28421b24424b5c1b2842');
	const decodeOnlySamples=[
		['GB18030','中文文本 € é'],
		['GBK','简体中文'],
		['GB2312','你好，世界'],
		['BIG5','繁體中文'],
		['BIG5-HKSCS','繁體中文'],
		['EUC-KR','한국어 텍스트 똥'],
	];
	for(const [cs,s] of decodeOnlySamples){
		// bytes from the browser's encoder side: TextDecoder only decodes, so
		// encode by search over the two-byte space of this charset
		const label=cs==='BIG5-HKSCS'?'big5':cs==='GB2312'?'gbk':cs.toLowerCase();
		const bytes=encodeWith(label,s);
		assert.equal(text(conv('UTF-8',cs,bytes)),s,cs);
		const e={value:null};
		assert.equal(enc.g_convert(new TextEncoder().encode(s),-1,cs,'UTF-8',null,null,e),null);
		assert.equal(e.value.code,enc.G_CONVERT_ERROR_NO_CONVERSION);
	}
});

// an encoder for a few characters built from TextDecoder: the first
// two-byte (or four-byte GB18030) sequence that decodes to each character
function encodeWith(label,s){
	const decoder=new TextDecoder(label),out=[];
	for(const ch of s){
		const cp=ch.codePointAt(0);
		if(cp<0x80){out.push(cp);continue;}
		let found=null;
		for(let a=0x81;a<0xff&&!found;a++)for(let b=0x40;b<0xff&&!found;b++)if(decoder.decode(Uint8Array.of(a,b))===ch)found=[a,b];
		if(!found&&label==='gb18030')
			for(let a=0x81;a<0x85&&!found;a++)for(let b=0x30;b<0x3a&&!found;b++)for(let c=0x81;c<0xff&&!found;c++)for(let d=0x30;d<0x3a&&!found;d++)if(decoder.decode(Uint8Array.of(a,b,c,d))===ch)found=[a,b,c,d];
		if(!found)throw Error('no '+label+' bytes for U+'+cp.toString(16));
		out.push(...found);
	}
	return Uint8Array.from(out);
}
