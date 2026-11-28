// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-encoding.c, and the g_convert
// stand-in, differential against the host GLib and glibc iconv.
// Run: node --test src/xfce/mousepad/mousepad-encoding.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as enc from './mousepad-encoding.ts';

// the oracle: g_convert as is, and read_bom/write_bom copied from
// mousepad-encoding.c with the MousepadEncoding enum copied from the header
const oracleSource=String.raw`
#include <glib.h>
#include <stdio.h>
#include <string.h>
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
          out = g_convert ((const gchar *) buf, len, f[1], f[2], NULL, &written, &error);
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
	writeFileSync(join(dir,'oracle.c'),oracleSource);
	const cc=spawnSync('cc',['-O1','-o',join(dir,'oracle'),join(dir,'oracle.c'),...flags.stdout.trim().split(/\s+/)],{encoding:'utf8'});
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

const singleByte=enc.encoding_infos.map(i=>i.charset).filter(c=>c&&!/^(UTF|UCS)/.test(c)&&!enc.MOUSEPAD_UNSUPPORTED_CHARSETS.includes(c));
const unicode=['UTF-8','UTF-7','UTF-16LE','UTF-16BE','UCS-2LE','UCS-2BE','UTF-32LE','UTF-32BE'];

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

test('single-byte decoders: every byte of every charset',{skip},()=>{
	const cases=[];
	for(const cs of singleByte)for(let b=0;b<256;b++)cases.push(['UTF-8',cs,Uint8Array.of(b)]);
	assert.equal(differential(cases),singleByte.length*256);
});

test('single-byte encoders: U+0000 to U+2FFF, U+F900 to U+FFFF, tags and astral samples',{skip},()=>{
	const cps=[];
	for(let c=0;c<0x3000;c++)if(c<0xd800||c>0xdfff)cps.push(c);
	for(let c=0xf900;c<0x10000;c++)cps.push(c);
	cps.push(0xe0000,0xe0001,0xe0020,0xe007f,0xe0080,0x1f600,0x10ffff,0x10000);
	let n=0;
	for(const cs of singleByte){
		const cases=cps.map(c=>[cs,'UTF-8',utf8([c])]);
		n+=differential(cases);
	}
	assert.ok(n>singleByte.length*12000);
});

test('composing decoders and encoders: CP1255, CP1258, TCVN on random text',{skip},()=>{
	const r=rng(1255);
	const cases=[];
	for(const cs of ['WINDOWS-1255','WINDOWS-1258','TCVN']){
		// bytes the charset defines, biased toward combining marks
		const valid=[];for(let b=0;b<256;b++){const e={value:null};if(enc.g_convert(Uint8Array.of(b),1,'UTF-8',cs,null,null,e))valid.push(b);}
		const marks=cs==='WINDOWS-1255'?[0xc0,0xc4,0xc8,0xcc,0xd1,0xd2,0xf9,0xe0,0xe1]:[0xcc,0xec,0xd2,0xde,0xf2,0xb0,0xb1,0xb2,0xb3,0xb4,0x41,0x61,0x55,0x6f];
		for(let i=0;i<3000;i++){
			const len=1+Math.floor(r()*8);
			cases.push(['UTF-8',cs,Uint8Array.from({length:len},()=>r()<0.6?marks[Math.floor(r()*marks.length)]:valid[Math.floor(r()*valid.length)])]);
		}
		// precomposed and decomposed Latin and Hebrew text, encoded
		for(let i=0;i<2000;i++){
			const len=1+Math.floor(r()*6);
			cases.push([cs,'UTF-8',utf8(Array.from({length:len},()=>{const p=r();return p<0.4?0xc0+Math.floor(r()*0x1c0):p<0.6?0x1ea0+Math.floor(r()*0x5a):p<0.7?0x300+Math.floor(r()*0x30):p<0.85?0x5b0+Math.floor(r()*0x40):0xfb1d+Math.floor(r()*0x32);}))]);
		}
	}
	assert.equal(differential(cases),15000);
});

test('Unicode codecs: random and edge-case bytes and text',{skip},()=>{
	const r=rng(16);
	const cases=[];
	const edges=['-','2b','2b2d','2b41','2b4147452d','2b414745','2b4147462d','2b41472d','612b622d63','2b2144','2b2f76382d41','2b324433654141','2b324433654141412d','2b4e6f2d','5c','7e','7d','2b41414141','2b3244382d','2b3344412d'];
	for(const h of edges)cases.push(['UTF-8','UTF-7',unhex(h)]);
	const utf8Edges=['c3','e282','e2','f09f98','c0af','e080af','eda080','f4908080','f5808080','f88080808080','80','ff','c328','e228a1','f0288cbc','4142c3'];
	for(const h of utf8Edges)for(const to of ['ISO-8859-1','UTF-16LE','UCS-2BE','UTF-32BE'])cases.push([to,'UTF-8',unhex(h)]);
	for(const cs of unicode.slice(1)){
		for(let i=0;i<1500;i++){
			const len=Math.floor(r()*9);
			const pick=cs==='UTF-7'?[0x2b,0x2d,0x41,0x2f,0x7a,0x30,0x21,0x5c,0x7e,0x20,0x0a,0x80]:[0x00,0xd8,0xdc,0xdf,0xff,0xfe,0x41,0x10,0x11,0xdb];
			cases.push(['UTF-8',cs,Uint8Array.from({length:len},()=>r()<0.85?pick[Math.floor(r()*pick.length)]:Math.floor(r()*256))]);
		}
		for(let i=0;i<1500;i++){
			const len=Math.floor(r()*7);
			cases.push([cs,'UTF-8',utf8(Array.from({length:len},()=>{const p=r();if(p<0.3)return Math.floor(r()*0x80);if(p<0.5)return [0x2b,0x2d,0x21,0x5c,0x7e,0x2f,0x41][Math.floor(r()*7)];if(p<0.7)return 0x80+Math.floor(r()*0x7f80);if(p<0.8)return 0xe000+Math.floor(r()*0x2000);if(p<0.9)return 0xe0000+Math.floor(r()*0x100);return 0x10000+Math.floor(r()*0xfffff);}))]);
		}
	}
	assert.ok(differential(cases)>20000);
});

test('unsupported charsets fail like iconv_open EINVAL',{skip},()=>{
	for(const cs of enc.MOUSEPAD_UNSUPPORTED_CHARSETS){
		if(cs!=='ISO-8859-8-I')assert.equal(convert('UTF-8',cs,Uint8Array.of(0x41)),'ERR g_convert_error 0 Conversion from character set \u201c'+cs+'\u201d to \u201cUTF-8\u201d is not supported');
		assert.equal(convert(cs,'UTF-8',Uint8Array.of(0x41)),'ERR g_convert_error 0 Conversion from character set \u201cUTF-8\u201d to \u201c'+cs+'\u201d is not supported');
	}
	// glibc has no module for these two, so the oracle agrees byte for byte
	assert.equal(differential(['ISO-8859-8-I','HZ','x-unknown'].flatMap(cs=>[['UTF-8',cs,Uint8Array.of(0x41)],[cs,'UTF-8',Uint8Array.of(0x41)]])),6);
	// the CJK modules exist on the host: this is the documented divergence
	const cjk=enc.MOUSEPAD_UNSUPPORTED_CHARSETS.filter(cs=>cs!=='ISO-8859-8-I'&&cs!=='HZ');
	assert.deepEqual(run(cjk.map(cs=>'conv UTF-8 '+cs+' 41')),cjk.map(()=>'OK 41'));
});

test('partial and illegal input from the UTF-16 and UTF-32 decoders',()=>{
	assert.equal(convert('UTF-8','UTF-16LE',Uint8Array.of(0x41,0x00,0x42)),'ERR g_convert_error 3 Partial character sequence at end of input');
	assert.equal(convert('UTF-8','UTF-16LE',Uint8Array.of(0x00,0xd8)),'ERR g_convert_error 3 Partial character sequence at end of input');
	assert.equal(convert('UTF-8','UTF-16BE',Uint8Array.of(0xdc,0x00)),'ERR g_convert_error 1 Invalid byte sequence in conversion input');
	assert.equal(convert('UTF-8','UTF-32LE',Uint8Array.of(0,0,0x11,0)),'ERR g_convert_error 1 Invalid byte sequence in conversion input');
	assert.equal(convert('ISO-8859-1','UTF-8',utf8([0x20ac])),'ERR g_convert_error 1 Invalid byte sequence in conversion input');
});
