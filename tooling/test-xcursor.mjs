import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {readXcursor,resizeCursor,cursorPng} from '../src/dom/xcursor.ts';
import {decodePng} from './cdp-browser.mjs';

const base='public/cursors/kittydog/cursors/';
const files=await readdir(base);
assert.equal(files.length,80);
for(const name of files){
	const bytes=await readFile(base+name);
	const offset=bytes.readUInt32LE(24), start=offset+bytes.readUInt32LE(offset);
	const expected=Buffer.alloc(32*32*4);
	for(let i=0;i<expected.length;i+=4)expected.set([bytes[start+i+2],bytes[start+i+1],bytes[start+i],bytes[start+i+3]],i);
	for(const size of [32,64]){
		const img=resizeCursor(readXcursor(Uint8Array.from(bytes).buffer,size),size);
		const png=decodePng(Buffer.from((await cursorPng(img)).split(',')[1],'base64'));
		assert.equal(png.width,size);assert.equal(png.height,size);
		assert.equal(img.xhot,bytes.readUInt32LE(offset+24)*size/32);
		assert.equal(img.yhot,bytes.readUInt32LE(offset+28)*size/32);
		for(let y=0;y<size;y++)for(let x=0;x<size;x++){
			const ref=4*(Math.floor(y*32/size)*32+Math.floor(x*32/size));
			assert.deepEqual(png.data.subarray((y*size+x)*4,(y*size+x+1)*4),expected.subarray(ref,ref+4),name);
		}
	}
}
console.log('PASS all 80 Xcursor files exact RGBA and hotspots, 32px and 64px nearest-neighbor');
