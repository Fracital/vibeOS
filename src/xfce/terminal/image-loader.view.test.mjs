// terminal-image-loader.c behavior of image-loader.view.ts: the geometry
// of the five styles, the background fill pixel, the cache rules and the
// asynchronous guest read and PNG decode.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {installDom} from './dialogs.test-env.mjs';
installDom();
const m=await import('./image-loader.view.ts');
const {TerminalPreferencesView}=await import('./preferences-dialog.view.ts');

// an 8-bit RGBA PNG
function png(width,height,pixel){
	const crcTable=Array.from({length:256},(_,n)=>{let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
	const crc=b=>{let c=0xffffffff;for(const x of b)c=crcTable[(c^x)&255]^(c>>>8);return (c^0xffffffff)>>>0;};
	const chunk=(type,data)=>{const b=Buffer.alloc(12+data.length);b.writeUInt32BE(data.length,0);b.write(type,4,'ascii');data.copy(b,8);b.writeUInt32BE(crc(b.subarray(4,8+data.length)),8+data.length);return b;};
	const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=6;
	const raw=Buffer.alloc((width*4+1)*height);
	for(let y=0;y<height;y++)for(let x=0;x<width;x++)Buffer.from(pixel(x,y)).copy(raw,y*(width*4+1)+1+x*4);
	return new Uint8Array(Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]));
}

test('tiled: copy_area rectangles clipped at the right and bottom edges',()=>{
	assert.deepEqual(m.tileAreas(30,20,50,30),[
		{x:0,y:0,width:30,height:20},{x:0,y:20,width:30,height:10},
		{x:30,y:0,width:20,height:20},{x:30,y:20,width:20,height:10}]);
});

test('centered: dx/dy are clamped at 0, offsets keep the negative half for a larger image',()=>{
	assert.deepEqual(m.centerGeometry(100,50,300,200),{destX:100,destY:75,destWidth:100,destHeight:50,offsetX:100,offsetY:75,scaleX:1,scaleY:1});
	// odd difference: C integer division truncates toward zero (-25 / 2 = -12)
	assert.deepEqual(m.centerGeometry(325,250,300,200),{destX:0,destY:0,destWidth:300,destHeight:200,offsetX:-12,offsetY:-25,scaleX:1,scaleY:1});
});

test('scaled: the smaller scale for both axes, letterboxed in the other one',()=>{
	assert.deepEqual(m.scaleGeometry(200,100,300,300),{destX:0,destY:75,destWidth:300,destHeight:150,offsetX:0,offsetY:75,scaleX:1.5,scaleY:1.5});
	assert.deepEqual(m.scaleGeometry(100,200,300,300),{destX:75,destY:0,destWidth:150,destHeight:300,offsetX:75,offsetY:0,scaleX:1.5,scaleY:1.5});
});

test('stretched: independent scales over the whole target',()=>{
	assert.deepEqual(m.stretchGeometry(200,100,300,300),{destX:0,destY:0,destWidth:300,destHeight:300,offsetX:0,offsetY:0,scaleX:1.5,scaleY:3});
});

test('filled: the larger scale, the overflow split between both sides',()=>{
	const g=m.fillGeometry(200,100,300,300);
	assert.equal(g.scaleX,3);assert.equal(g.scaleY,3);
	assert.equal(g.offsetX,-150);assert.equal(g.offsetY,0);
	const h=m.fillGeometry(100,200,300,300);
	assert.equal(h.offsetX,0);assert.equal(h.offsetY,-150);
});

test('the background fill pixel has a zero alpha byte, as upstream computes it',()=>{
	assert.deepEqual(m.backgroundFillPixel({red:1,green:0.5,blue:0,alpha:1}),[255,127,0,0]);
	assert.deepEqual(m.pixbufFileInfo(new Uint8Array([71,73,70,56,57,97,3,0,2,0])),{format:'gif',width:3,height:2});
});

test('load: NULL until the guest image is decoded, then styles, cache and the TILED reuse rule',async()=>{
	const prefs=new TerminalPreferencesView(()=>{});
	const bytes=png(2,2,(x,y)=>[x*255,y*255,0,255]);
	let reads=0;
	const loader=new m.TerminalImageLoader(prefs,async path=>{reads++;if(path!=='/img.png')throw Error('ENOENT');return bytes;});
	assert.equal(loader.load(10,10),null,'no file selected');
	prefs.changed('background-image-file','/img.png');
	let changed=0;loader.connect('changed',()=>changed++);
	const decoded=new Promise(r=>loader.connect('changed',r));
	assert.equal(loader.load(10,10),null,'read pending');
	await decoded;
	assert.equal(changed,1);assert.equal(reads,1);
	const tiled=loader.load(4,4);
	assert.deepEqual([...tiled.data.subarray(0,16)],[0,0,0,255,255,0,0,255,0,0,0,255,255,0,0,255]);
	assert.equal(loader.load(3,3),tiled,'a larger cached pixbuf serves TILED');
	assert.equal(loader.load(1,5),null,'width <= 1');
	prefs.changed('background-image-style',m.TERMINAL_BACKGROUND_STYLE_CENTERED);
	prefs.changed('color-background','#ff0000');
	const centered=loader.load(4,4);
	assert.notEqual(centered,tiled);
	assert.deepEqual([...centered.data.subarray(0,4)],[255,0,0,0],'background color, alpha 0');
	assert.deepEqual([...centered.data.subarray((1*4+1)*4,(1*4+1)*4+4)],[0,0,0,255],'image starts at (1,1)');
	for(let i=0;i<12;i++)loader.load(5+i,5);
	assert.equal(loader.cacheLength(),m.CACHE_SIZE-1);
	prefs.changed('background-image-file','/missing.png');
	const warn=console.warn;const warned=new Promise(r=>{console.warn=(...a)=>{console.warn=warn;r(a[0]);};});
	assert.equal(loader.load(4,4),null);
	assert.equal(await warned,'Unable to load background image file "/missing.png"');
	assert.equal(loader.load(4,4),null,'unreadable file');
	assert.equal(m.terminalImageLoaderGet(prefs,async()=>bytes),m.terminalImageLoaderGet(prefs,async()=>bytes));
});

test('the first gif frame decodes through the wasm gif loader',async()=>{
	const prefs=new TerminalPreferencesView(()=>{});
	// GIF89a 2x1, 2-color global table (red, blue), pixels [0,1]
	const gif=new Uint8Array([71,73,70,56,57,97,2,0,1,0,128,0,0,255,0,0,0,0,255,44,0,0,0,0,2,0,1,0,0,2,2,68,10,0,59]);
	assert.deepEqual(m.pixbufFileInfo(gif),{format:'gif',width:2,height:1});
	const loader=new m.TerminalImageLoader(prefs,async()=>gif);
	const decoded=new Promise(r=>loader.connect('changed',r));
	prefs.changed('background-image-file','/a.gif');
	assert.equal(loader.load(10,10),null,'read pending');
	await decoded;
	prefs.changed('background-image-style',m.TERMINAL_BACKGROUND_STYLE_STRETCHED);
	const p=loader.load(8,4);
	assert.ok(p.data[0]>200&&p.data[2]<60,'left is red');
	assert.ok(p.data[(8-1)*4+2]>200&&p.data[(8-1)*4]<60,'right is blue');
});

test('stretched and filled cover every target pixel',async()=>{
	const prefs=new TerminalPreferencesView(()=>{});
	const loader=new m.TerminalImageLoader(prefs,async()=>png(2,1,x=>x?[0,0,255,255]:[255,0,0,255]));
	const decoded=new Promise(r=>loader.connect('changed',r));
	prefs.changed('background-image-file','/a.png');loader.load(2,2);
	await decoded;
	for(const style of [m.TERMINAL_BACKGROUND_STYLE_STRETCHED,m.TERMINAL_BACKGROUND_STYLE_FILLED,m.TERMINAL_BACKGROUND_STYLE_SCALED]){
		prefs.changed('background-image-style',style);
		const p=loader.load(8,4);
		const alpha=[];for(let i=3;i<p.data.length;i+=4)alpha.push(p.data[i]);
		if(style===m.TERMINAL_BACKGROUND_STYLE_SCALED)assert.equal(alpha.filter(a=>a===255).length,8*4,'8x4 is exactly 2x1 scaled by 4');
		else assert.ok(alpha.every(a=>a===255),'style '+style);
		assert.ok(p.data[0]>200&&p.data[2]<60,'left is red');
		assert.ok(p.data[(8-1)*4+2]>200,'right is blue');
	}
});
