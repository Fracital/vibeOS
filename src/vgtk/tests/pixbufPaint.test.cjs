const {test}=require('node:test');
const assert=require('node:assert/strict');
const {multiplyByte,compositePixbuf,decodePixbufPng}=require('../../../.parity/vgtk-tests/theme/pixbufPaint.js');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAG0lEQVR4nGOYPmv2bz0TMzGG/wwM/////88AAEhmCHG3IrY8AAAAAElFTkSuQmCC','base64');
test('GDK premultiplication and pixman opaque OVER use integer rounded channels',async()=>{
	const p=await decodePixbufPng(png);
	assert.equal(p.width,2);assert.equal(p.height,2);
	assert.deepEqual([...p.data],[151,154,155,251,46,52,54,22,255,0,0,255,255,255,255,0]);
	assert.deepEqual([...compositePixbuf(p,[255,255,255])],[153,156,157,255,237,237,238,255,255,0,0,255,255,255,255,255]);
	assert.deepEqual([...compositePixbuf(p,[255,255,255],[151,154,155])],[153,156,157,255,246,246,246,255,151,154,155,255,255,255,255,255]);
	for(let a=0;a<256;a++)for(let c=0;c<256;c++)assert.equal(multiplyByte(c,a),Math.round(c*a/255));
	await assert.rejects(decodePixbufPng(png.subarray(0,png.length-12)));
	const interlaced=Buffer.from(png);interlaced[28]=1;await assert.rejects(decodePixbufPng(interlaced));
});

test('Adam7 interlaced PNG reconstructs original straight RGBA',async()=>{
	const interlaced=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAAEFsT2yAAAAHElEQVR4nGOYPmv2bwY9EzMxhv8MDP/////PAABLLghxaDEglQAAAABJRU5ErkJggg==','base64');
	assert.deepEqual(await decodePixbufPng(interlaced),await decodePixbufPng(png));
});

test('symbolic PNG palette weights and alpha are applied after scaling',()=>{
 const {colorSymbolicPixbuf}=require('../../../.parity/vgtk-tests/theme/pixbufPaint.js');
 const palette={foreground:[46,52,54],success:[0,200,0],warning:[255,128,0],error:[200,0,0],alpha:255};
 const p={width:4,height:1,data:Uint8Array.from([0,0,0,255,0,0,0,128,255,0,0,255,0,0,255,0])};
 const out=colorSymbolicPixbuf(p,palette);
 assert.deepEqual([...out.data],[46,52,54,255,46,52,54,128,0,200,0,255,0,0,0,0]);
 assert.deepEqual([...compositePixbuf(out,[246,245,244])].slice(0,4),[46,52,54,255]);
 assert.equal(colorSymbolicPixbuf(p,{...palette,alpha:127}).data[7],63);
 assert.equal(p.data[0],0);
});


test('native cell pixbuf only admits exact device-pixel content allocation',()=>{
 const {nativeCellPixbufSize}=require('../../../.parity/vgtk-tests/theme/pixbufPaint.js');
 assert.equal(nativeCellPixbufSize({width:24,height:24},24,24,1),true);
 assert.equal(nativeCellPixbufSize({width:48,height:48},24,24,2),true);
 assert.equal(nativeCellPixbufSize({width:24,height:24},24,24,2),false);
 assert.equal(nativeCellPixbufSize({width:48,height:48},24.5,24,2),false);
 assert.equal(nativeCellPixbufSize({width:48,height:32},24,24,2),false);
 assert.equal(nativeCellPixbufSize({width:0,height:0},0,0,1),false);
});


test('cell pixbuf profile metadata does not alter decoded straight RGBA',async()=>{
 const c=Buffer.from('AAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTw=','base64');
 // The PNG decoder, like the raw GDK pixbuf path, uses straight pixel
 // samples rather than performing color management when opted in.
 const withProfile=Buffer.concat([png.subarray(0,33),c,png.subarray(33)]);
 await assert.rejects(decodePixbufPng(withProfile));
 assert.deepEqual(await decodePixbufPng(withProfile,{allowProfile:true}),await decodePixbufPng(png));
});

test('only a registered client boundary permits an exact identity filter',()=>{
 const {identityClientFilter,registerIdentityClientFilter,unregisterIdentityClientFilter}=require('../../../.parity/vgtk-tests/theme/pixbufPaint.js');
 const root={},other={};
 assert.equal(identityClientFilter(root,{filter:'none'}),true);
 assert.equal(identityClientFilter(root,{filter:'opacity(1)'}),false);
 registerIdentityClientFilter(root);
 assert.equal(identityClientFilter(root,{filter:'opacity(1)'}),true);
 assert.equal(identityClientFilter(root,{filter:'opacity(0.5)'}),false);
 assert.equal(identityClientFilter(root,{filter:'opacity(1) blur(1px)'}),false);
 assert.equal(identityClientFilter(other,{filter:'opacity(1)'}),false);
 unregisterIdentityClientFilter(root);
 assert.equal(identityClientFilter(root,{filter:'opacity(1)'}),false);
 assert.equal(identityClientFilter(root,{filter:'none'}),true);
});
