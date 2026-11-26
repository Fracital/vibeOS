const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mirrorGuestFontTree,gtkTextFontOptions,GuestPageText}=require('../../../.parity/vgtk-tests/theme/guestText.js');

test('Pango layout uses owning theme scope and leaves the global context unchanged',()=>{
	const calls=[];const module={ccall(name,result,types,args){calls.push([name,args]);return 1;}};
	const global=gtkTextFontOptions('Sans 10',96,'en',1,1,'hintslight','none');
	const scoped=gtkTextFontOptions('DejaVu Sans 9',96,'en',-1,-1);
	const service=new GuestPageText(module,global);
	const parent={dataset:{vgtkThemeScope:'vgtk-process-1'},parentElement:null};
	const node={dataset:{},classList:{contains:()=>false},parentElement:parent};
	service.setScopeOptions('vgtk-process-1',scoped);
	assert.deepEqual(service.fontOptions(node),scoped);
	assert.deepEqual(service.fontOptions(),global);
	service.createLayout({direction:1},node).dispose();
	assert.deepEqual(calls.find(([name])=>name==='vgtk_text_new')[1].slice(1),['DejaVu Sans 9','en',1,96,0,0,2,0]);
	service.removeScopeOptions('vgtk-process-1');assert.deepEqual(service.fontOptions(node),global);
	service.dispose();
});
test('mirror actual guest font tree, preserve symlinks and omit missing optional roots',async()=>{
	const dirs=new Set(),files=new Map(),links=new Map();
	const entries={'/etc/fonts':{mode:0o40755},'/etc/fonts/fonts.conf':{mode:0o100644},'/etc/fonts/alias':{mode:0o120777,target:'fonts.conf'}};
	await mirrorGuestFontTree(async(op,path)=>{
		if(op==='exists')return path in entries;
		if(op==='stat')return entries[path];
		if(op==='list')return ['fonts.conf','alias'];
		if(op==='read')return new Uint8Array([7,9]);
		throw Error(op);
	},{mkdirTree:p=>dirs.add(p),writeFile:(p,b)=>files.set(p,b),symlink:(t,p)=>links.set(p,t)},['/etc/fonts','/missing']);
	assert.deepEqual([...files],[['/etc/fonts/fonts.conf',new Uint8Array([7,9])]]);
	assert.deepEqual([...links],[['/etc/fonts/alias','fonts.conf']]);
	assert(dirs.has('/etc/fonts'));
});
test('GTK Xft options retain defaults and map hinting/antialias/subpixel modes',()=>{
	const opts=(a,h,style,rgba)=>gtkTextFontOptions('Sans 10',96,'en',a,h,style,rgba);
	assert.deepEqual(opts(-1,-1),{description:'Sans 10',dpi:96,language:'en',direction:0,subpixelOrder:0,hintStyle:0,antialias:0,hintMetrics:2});
	assert.equal(opts(1,1,'hintslight','rgb').hintStyle,2);
	assert.equal(opts(1,1,'hintslight','rgb').antialias,3);
	assert.equal(opts(1,0,'hintfull','none').hintStyle,1);
	assert.equal(opts(1,0,'hintfull','none').antialias,2);
	assert.equal(opts(0,1,'hintfull','vbgr').subpixelOrder,4);
	assert.equal(opts(0,1,'hintfull','vbgr').antialias,1);
});
