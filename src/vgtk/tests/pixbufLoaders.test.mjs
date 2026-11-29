// theme/ioPng.ts, theme/ioGif.ts and theme/pixbufLoader.ts against the real
// gdk-pixbuf 2.44.8 loaders over libpng 1.6.60 (pixbuf-loader-oracle.json,
// written by build-pixbuf-loader-oracle.sh from the same corpus)
import './vgtk.test-env.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pngCorpus,gifCorpus} from './pixbuf-corpus.mjs';

const {gdkPixbufNewFromBytes,gdkPixbufGetModule,gdkPixbufGetFileInfo}=await import('../theme/pixbufLoader.ts');
const {scalePixbuf}=await import('../theme/pixops.ts');
const oracle=JSON.parse(readFileSync(new URL('./pixbuf-loader-oracle.json',import.meta.url),'utf8'));
const digest=p=>{
	// the oracle prints alpha 255 for an RGB pixbuf, as Pixbuf.data stores it
	return createHash('sha256').update(p.data).digest('hex');
};
async function check(name,bytes){
	const expected=oracle[name];
	assert.ok(expected!==undefined,'no oracle result for '+name);
	let got=null;
	try{const p=await gdkPixbufNewFromBytes(bytes);got={width:p.width,height:p.height,hasAlpha:p.hasAlpha===true,sha256:digest(p)};}
	catch{got=null;}
	assert.deepEqual(got,expected,name);
}

test('gdk_pixbuf__png_image_load decodes every PNG bit depth, colour type, tRNS and Adam7 case as libpng does',async()=>{
	const files=pngCorpus();let n=0;
	for(const [name,bytes] of Object.entries(files))if(name.startsWith('png-t')){await check(name,bytes);n++;}
	assert.equal(n,240);
});
test('libpng chunk rules: CRC, ordering, unknown chunks, zlib stream ends, IHDR checks',async()=>{
	for(const [name,bytes] of Object.entries(pngCorpus()))if(!name.startsWith('png-t'))await check(name,bytes);
});
test('gdk_pixbuf__gif_image_load returns the first frame on a transparent canvas',async()=>{
	for(const [name,bytes] of Object.entries(gifCorpus()))await check(name,bytes);
});
test('_gdk_pixbuf_get_module picks png or gif by signature, nothing else',()=>{
	const files=pngCorpus(),gifs=gifCorpus();
	assert.equal(gdkPixbufGetModule(files['png-t2-d8-i0-3x5']),'png');
	assert.equal(gdkPixbufGetModule(gifs['gif-87a']),'gif');
	assert.equal(gdkPixbufGetModule(Uint8Array.from([0xff,0xd8,0xff,0xe0])),undefined);
	assert.equal(gdkPixbufGetModule(Uint8Array.from([0x42,0x4d,0,0])),undefined);
	assert.equal(gdkPixbufGetModule(Uint8Array.from([0x89,0x50,0x4e])),undefined);
	return assert.rejects(gdkPixbufNewFromBytes(Uint8Array.from([0xff,0xd8,0xff,0xe0,0,0])));
});
test('gdk_pixbuf_get_file_info reports the header size',()=>{
	assert.deepEqual(gdkPixbufGetFileInfo(pngCorpus()['png-t6-d16-i1-17x9']),{format:'png',width:17,height:9});
	assert.deepEqual(gdkPixbufGetFileInfo(gifCorpus()['gif-two-frames']),{format:'gif',width:12,height:10});
	assert.equal(gdkPixbufGetFileInfo(gifCorpus()['gif-zero-size']),undefined);
	assert.equal(gdkPixbufGetFileInfo(pngCorpus()['png-chunk-critical-unknown']),undefined);
});
test('a GIF static image decodes and scales like a PNG (loader decode plus pixops scale)',async()=>{
	// decodePixbufAtSize in the protected pixops chunk stays PNG-only; GIF
	// goes through the loader then pixops scalePixbuf, as image-loader.view.ts does
	const p=scalePixbuf(await gdkPixbufNewFromBytes(gifCorpus()['gif-long-runs']),32,32,'bilinear');
	assert.equal(p.width,32);assert.equal(p.height,32);assert.equal(p.hasAlpha,true);
});
