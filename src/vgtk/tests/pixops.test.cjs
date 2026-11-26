const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {scalePixbuf,decodePixbufAtSize,saturateAndPixelate}=require('../../../.parity/vgtk-tests/theme/pixops.js');
const oracle=require('./pixops-oracle.json');
const hash=p=>createHash('sha256').update(p.data).digest('hex');
function source(w,h,a){const data=new Uint8Array(w*h*4);for(let y=0;y<h;y++)for(let x=0;x<w;x++)for(let c=0;c<4;c++)data[(y*w+x)*4+c]=!a&&c===3?255:(x*47+y*29+c*61+x*y*13+c*x*7)&255;return {width:w,height:h,data,hasAlpha:!!a};}
// Digests from independent GdkPixbuf 2.42.12, pixops-oracle.c. These are
// assertions on computed pixels, never image data used by the port.
test('pixops exact RGB/RGBA scaling, all interpolators and two-step reduction',()=>{
 for(const [key,digest] of Object.entries(oracle)){if(!key.startsWith('scale:'))continue;const [a,w,h,dw,dh,m]=key.split(':').slice(1).map(Number);const p=scalePixbuf(source(w,h,a),dw,dh,['nearest','tiles','bilinear','hyper'][m]);assert.equal(hash(p),digest,key);assert.equal(p.width,dw);assert.equal(p.height,dh);}
});
test('saturation/pixelation exact including alpha and oversaturation',()=>{
 for(const [key,digest] of Object.entries(oracle)){if(!key.startsWith('sat:'))continue;const [a,s,p]=key.split(':').slice(1).map(Number);assert.equal(hash(saturateAndPixelate(source(7,5,a),s,!!p)),digest,key);}
});
test('decode PNG at requested size preserves ratio and straight alpha',async()=>{
 const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAG0lEQVR4nGOYPmv2bz0TMzGG/wwM/////88AAEhmCHG3IrY8AAAAAElFTkSuQmCC','base64');const p=await decodePixbufAtSize(bytes,4,8);assert.equal(p.width,4);assert.equal(p.height,4);assert.equal(p.hasAlpha,true);const q=await decodePixbufAtSize(bytes,4,8,false);assert.equal(q.height,8);assert.equal(q.width,4);assert.deepEqual(q.data,scalePixbuf(await decodePixbufAtSize(bytes),4,8).data);
});
// Optional real installed wallpaper oracle; no checked-in image replay.
test('frozen guest wallpaper matches GdkPixbuf RGBA at both backing sizes',{skip:!process.env.VGTK_PIXBUF_WALLPAPER},async()=>{
 const bytes=readFileSync(process.env.VGTK_PIXBUF_WALLPAPER);const p=await decodePixbufAtSize(bytes);
 for(const [w,h,digest] of [[1422,800,'3abb45e591856b36a66e2f143f48c1c83ad1571db40f70a67188c3bf9735c038'],[2844,1600,'be050009ff1b5ab2357f459b2e2911a97bb6f4a0cad16f225781a560b6e9712e']]){assert.equal(hash(scalePixbuf(p,w,h)),digest);assert.equal(hash(await decodePixbufAtSize(bytes,w,h,false)),digest);}
});
