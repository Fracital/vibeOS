// Offline repro for lockstep diffs: the production TS module (with the
// production glyph compositor from guestTextBackend) against a native wasm
// text module, both fed the guest font tree from a staged rootfs.
// Usage:
//   node lockstep-probe.mjs build                 compile src/vgtk/theme to OUT
//   node lockstep-probe.mjs run INPUT.json        replay inputs, print diffs
// INPUT.json: [{font:[description,language,direction,dpi,aa,hintStyle,
//   hintMetrics,subpixel], text, options:[markup,widthUnits,heightUnits,wrap,
//   ellipsize,singleParagraph,alignment], entry?, cursor?:[byteIndex...],
//   draw?:{width,height,scale,x,y,color:[r,g,b,a]}}] or a lockstep report.
// Env: PROBE_OUT (compiled TS, default .parity/lockstep/probe-ts),
//   PROBE_NATIVE (wasm module .mjs), PROBE_ROOTFS (dir with rootfs.json/.data).
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,openSync,readSync,closeSync,readdirSync,writeFileSync,rmSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
const repo=resolve(dirname(fileURLToPath(import.meta.url)),'../../../..');
const out=resolve(process.env.PROBE_OUT??join(repo,'.parity/lockstep/probe-ts'));
const [cmd,inputFile]=process.argv.slice(2);
if(cmd==='build'){
	rmSync(out,{recursive:true,force:true});
	const tsc=join(repo,'node_modules/.bin/tsc');
	execFileSync(tsc,['--target','ES2022','--module','ES2022','--moduleResolution','bundler','--strict','--skipLibCheck','--rootDir',join(repo,'src/vgtk/theme'),'--outDir',out,
		join(repo,'src/vgtk/theme/textRasterizerTs.ts'),join(repo,'src/vgtk/theme/textRasterizer.ts'),join(repo,'src/vgtk/theme/guestTextBackend.ts'),join(repo,'src/vgtk/theme/guestText.ts')],{stdio:'inherit'});
	// Bundler-style relative imports need explicit extensions under Node.
	const walk=d=>{for(const e of readdirSync(d,{withFileTypes:true})){const p=join(d,e.name);if(e.isDirectory())walk(p);else if(p.endsWith('.js'))writeFileSync(p,readFileSync(p,'utf8').replace(/(from\s*'\.{1,2}\/[^']+?)(?<!\.js)'/g,"$1.js'"));}};
	walk(out);console.log('compiled',out);process.exit(0);
}
assert.equal(cmd,'run');
const load=n=>import(pathToFileURL(join(out,n)).href);
const {createTsGuestTextModule}=await load('textRasterizerTs.js');
const {guestGlyphCompositor}=await load('guestTextBackend.js');
const {PangoTextRasterizer}=await load('textRasterizer.js');
const {guestFontRoots}=await load('guestText.js');
const nativePath=process.env.PROBE_NATIVE??join(repo,'.parity/lockstep/oracle/native-text-oracle.mjs');
const rootfs=process.env.PROBE_ROOTFS??'/home/dev/.cache/vibeos-coord/native-current/public-native/session';
const env={HOME:'/home/user',LANG:'C',XDG_DATA_DIRS:'/usr/local/share:/usr/share',XDG_CACHE_HOME:'/tmp/vgtk-probe'};
const native=await (await import(pathToFileURL(resolve(nativePath)).href)).default();
Object.assign(native.ENV,env);
const ts=createTsGuestTextModule(guestGlyphCompositor,env);
const roots=guestFontRoots(env),wanted=p=>roots.some(r=>p===r||p.startsWith(r+'/'));
const manifest=JSON.parse(readFileSync(join(rootfs,'rootfs.json'))),fd=openSync(join(rootfs,'rootfs.data'),'r');
for(const [p] of manifest.dirs)if(wanted(p))for(const m of [native,ts])m.FS.mkdirTree(p);
for(const [file,,start,end] of manifest.files){
	if(!wanted(file))continue;
	const bytes=Buffer.alloc(end-start);readSync(fd,bytes,0,bytes.length,start);
	for(const m of [native,ts]){m.FS.mkdirTree(dirname(file));m.FS.writeFile(file,new Uint8Array(bytes));}
}
for(const [p,target] of manifest.links)if(wanted(p))for(const m of [native,ts]){m.FS.mkdirTree(dirname(p));m.FS.symlink(target,p);}
closeSync(fd);
const config='/etc/fonts/fonts.conf',A=new PangoTextRasterizer(native,config),B=new PangoTextRasterizer(ts,config);
let rows=JSON.parse(readFileSync(inputFile));
if(!Array.isArray(rows))rows=rows.diffs.filter(d=>d.font&&(d.input||d.args)).map(d=>{
	const layout=d.name==='vgtk_text_layout'||d.name==='vgtk_text_layout_units';
	return {font:d.font,text:layout?d.args?.[1]??d.input?.text:d.input?.text,options:layout?d.args?.slice(2,9)??d.input?.options:d.input?.options,entry:layout?d.name:d.input?.entry??d.name,draw:d.target&&{...d.target,stride:undefined},cursor:d.name==='vgtk_text_cursor'?[d.args?.[1]]:undefined};
});
const key=r=>JSON.stringify(r);const seen=new Set();rows=rows.filter(r=>!seen.has(key(r))&&seen.add(key(r)));
const fontOf=f=>({description:f[0],language:f[1],direction:f[2],dpi:f[3],antialias:f[4],hintStyle:f[5],hintMetrics:f[6],subpixelOrder:f[7]});
const optsOf=o=>({markup:!!o[0],width:o[1]===-1?-1:o[1]/1024,height:o[2]===-1?-1:o[2]<0?o[2]:o[2]/1024,wrap:o[3],ellipsize:o[4],singleParagraph:!!o[5],alignment:o[6]});
const flat=v=>[v.ink.x,v.ink.y,v.ink.width,v.ink.height,v.logical.x,v.logical.y,v.logical.width,v.logical.height,v.baseline,v.missingGlyphs];
let bad=0;
for(const r of rows){
	const a=A.createLayout(fontOf(r.font)),b=B.createLayout(fontOf(r.font)),o=optsOf(r.options),units=r.entry==='vgtk_text_layout_units';
	const res={font:r.font[0],text:r.text,options:r.options};
	const run=(l)=>{try{return flat(units?l.measureUnits(r.text,o):l.measure(r.text,o));}catch(e){return String(e);}};
	const metrics=l=>{try{return [...Object.values(l.fontMetrics()),...Object.values(l.contextMetrics())];}catch(e){return String(e);}};
	res.native=run(a);res.ts=run(b);let same=JSON.stringify(res.native)===JSON.stringify(res.ts);
	if(!process.env.PROBE_NO_METRICS){res.nativeMetrics=metrics(a);res.tsMetrics=metrics(b);same&&=JSON.stringify(res.nativeMetrics)===JSON.stringify(res.tsMetrics);}
	for(const draw of r.draw?[r.draw]:[1,2].map(scale=>({width:400*scale,height:96*scale,scale,x:3.25,y:5.5,color:[.1,.2,.3,1]}))){
		if(!same||!Array.isArray(res.native))break;
		const {width,height,scale,x,y,color}=draw,stride=width*4;
		const t1={pixels:new Uint8Array(stride*height),width,height,stride,scale},t2={...t1,pixels:new Uint8Array(stride*height)};
		const c={red:color[0],green:color[1],blue:color[2],alpha:color[3]};
		a.draw(t1,x,y,c);b.draw(t2,x,y,c);
		let n=0;for(let i=0;i<t1.pixels.length;i++)if(t1.pixels[i]!==t2.pixels[i])n++;
		res.drawDiffBytes=n;res.drawScale=scale;same=!n;
	}
	if(same&&r.cursor&&native._vgtk_text_cursor)for(const i of r.cursor){const ca=a.cursorPosition(i),cb=b.cursorPosition(i);if(JSON.stringify(ca)!==JSON.stringify(cb)){same=false;res.cursor={index:i,native:ca,ts:cb};}}
	a.dispose();b.dispose();
	if(!same){bad++;console.log(JSON.stringify(res));}
}
console.log('rows',rows.length,'different',bad);
A.dispose();B.dispose();native.PThread?.terminateAllThreads();
process.exit(bad?1:0);
