// Diagnostic replay of captured b packets through the exact checked-in GTK
// damage decoder. Plain ImageData backing isolates decoding from canvas host
// objects. No browser or production code is modified by this test.
import assert from 'node:assert/strict';
import {readFile,writeFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {inflateRawSync} from 'node:zlib';
import {runInNewContext} from 'node:vm';
import sharp from 'sharp';
const [root,upstreamSource]=process.argv.slice(2);
assert.ok(root&&upstreamSource,'usage: node replay-broadway-packets.mjs <evidence directory> <upstream broadway.js>');
const patch=await readFile('wasm/xfce/patches/gtk-3.24.53-broadway-damage.patch','utf8');
const start=patch.indexOf('+function decodeDamageBuffer('),end=patch.indexOf('+function cmdPutBuffer(',start);
assert.ok(start>=0&&end>start);
const fn=patch.slice(start,end).split('\n').filter(l=>l.startsWith('+')).map(l=>l.slice(1)).join('\n');
const original=await readFile(upstreamSource,'utf8');
const copy=original.slice(original.indexOf('function copyRect('),original.indexOf('function markRun('));
const decode=runInNewContext(copy+'\n'+fn+'\ndecodeDamageBuffer');
const ctx={createImageData:(width,height)=>({width,height,data:new Uint8ClampedArray(width*height*4)})};
const oracle=await sharp(join(root,'chromium-1x-initial-surface-0.png')).ensureAlpha().raw().toBuffer();
let frame=null;
const results=[];
const files=(await readdir(join(root,'packets'))).filter(f=>f.endsWith('.bin')).sort((a,b)=>Number(a.split('-')[1])-Number(b.split('-')[1]));
for(const name of files){
	const [,seq,w,h,op]=name.replace('.bin','').split('-');
	const packet=await readFile(join(root,'packets',name));
	const {imageData,damage}=decode(ctx,frame,+w,+h,op==='B'?packet:inflateRawSync(packet));
	frame=imageData;
	const bytes=frame.data;
	assert.equal(bytes.length,oracle.length);
	let hash=2166136261,black=0,transparent=0,differing=0;
	for(let i=0;i<bytes.length;i+=4){
		if(bytes[i]===0&&bytes[i+1]===0&&bytes[i+2]===0)black++;
		if(bytes[i+3]===0)transparent++;
		for(let c=0;c<4;c++)hash=Math.imul(hash^bytes[i+c],16777619);
		if(bytes[i]!==oracle[i]||bytes[i+1]!==oracle[i+1]||bytes[i+2]!==oracle[i+2]||bytes[i+3]!==oracle[i+3])differing++;
	}
	const result={name,seq:+seq,damage,black,transparent,hash:(hash>>>0).toString(16),differingFromChromium:differing};
	results.push(result);console.log(JSON.stringify(result));
	await sharp(Buffer.from(bytes),{raw:{width:+w,height:+h,channels:4}}).png().toFile(join(root,'packets',name+'.decoded.png'));
}
await writeFile(join(root,'packet-sequence-decoded.json'),JSON.stringify(results,null,2)+'\n');
assert.ok(results.length>=4);
assert.equal(results[2].black,0,'colored packet 3 decodes without black');
assert.equal(results[3].differingFromChromium,0,'packet 4 exact RGBA desktop');
assert.equal(results.at(-1).differingFromChromium,0,'final desktop exact RGBA');
