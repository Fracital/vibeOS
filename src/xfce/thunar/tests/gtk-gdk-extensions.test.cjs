const {test}=require('node:test');
const assert=require('node:assert/strict');
const {cairoCreateSurface}=require('../thunar-gdk-extensions.ts');
const gtk=require('../thunar-gtk-extensions.view.ts');
test('Cairo RGB24 conversion respects pixbuf rowstride and endian byte order',()=>{
	const p={width:1,height:2,rowstride:5,channels:3,pixels:Uint8Array.of(1,2,3,99,99,4,5,6)};
	assert.deepEqual(cairoCreateSurface(p,2),{width:1,height:2,stride:4,format:'RGB24',scale:2,pixels:Uint8Array.of(3,2,1,0,6,5,4,0)});
	assert.deepEqual(cairoCreateSurface(p,1,false).pixels,Uint8Array.of(0,1,2,3,0,4,5,6));
});
test('Cairo ARGB32 premultiplication is exact across all byte pairs',()=>{
	const pixels=new Uint8Array(256*256*4);
	for(let a=0;a<256;a++)for(let c=0;c<256;c++){const i=(a*256+c)*4;pixels.set([c,c,c,a],i)}
	const p={width:256,height:256,rowstride:1024,channels:4,pixels};
	const s=cairoCreateSurface(p,1);
	for(let a=0;a<256;a++)for(let c=0;c<256;c++){const i=(a*256+c)*4,t=c*a+127,v=((t>>>8)+t)>>>8;assert.equal(s.pixels[i],v);assert.equal(s.pixels[i+1],v);assert.equal(s.pixels[i+2],v);assert.equal(s.pixels[i+3],a)}
	assert.deepEqual(cairoCreateSurface({width:1,height:1,rowstride:4,channels:4,pixels:Uint8Array.of(255,100,50,128)},2,false).pixels,Uint8Array.of(128,128,50,25));
	assert.throws(()=>cairoCreateSurface({...p,pixels:new Uint8Array(2)},1),RangeError);
});
test('Gtk editable flags respect actual selection and editability',()=>{
	const entry={input:{selectionStart:0,selectionEnd:2},getProperty:()=>true};
	assert.equal(gtk.editableCanCopy(entry),true);assert.equal(gtk.editableCanCut(entry),true);assert.equal(gtk.editableCanPaste(entry),true);
	entry.getProperty=()=>false;
	assert.equal(gtk.editableCanCopy(entry),true);assert.equal(gtk.editableCanCut(entry),false);assert.equal(gtk.editableCanPaste(entry),false);
	entry.input.selectionEnd=0;
	assert.equal(gtk.editableCanCopy(entry),false);
	assert.equal(gtk.orientableCenterPos('horizontal',15,20),7);
	assert.equal(gtk.orientableCenterPos('vertical',15,21),10);
});
