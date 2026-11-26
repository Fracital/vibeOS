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
