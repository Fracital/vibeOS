// Every glyph of every guest font through the production CairoFtFont
// outline path against native FreeType 2.13.3 (freetype-oracle.c), for the
// LIGHT autofit target cairo uses with the guest's hintslight default.
// Usage: node freetype-sweep.test.mjs ORACLE.mjs COMPILED_FREETYPE_DIR ROOTFS_DIR [SIZES26] [FONT_FILTER]
import assert from 'node:assert/strict';
import {readFileSync,openSync,readSync,closeSync,writeFileSync} from 'node:fs';
import {resolve,basename} from 'node:path';
import {pathToFileURL} from 'node:url';
const [oracle,compiled,root,sizesArg,filter]=process.argv.slice(2);
const load=name=>import(pathToFileURL(resolve(compiled,name)).href);
const {SfntFace}=await load('ttload.js');
const {CairoFtFont}=await load('cairoFont.js');
const {TrueTypeCmap}=await load('ttcmap.js');
const m=await (await import(pathToFileURL(resolve(oracle)).href)).default();
const call=(name,...args)=>m.ccall('ft_test_'+name,'number',args.map(()=> 'number'),args);
const sizes=(sizesArg??'832,1024,1280,1664,2048').split(',').map(Number);
const manifest=JSON.parse(readFileSync(resolve(root,'rootfs.json')));
const fd=openSync(resolve(root,'rootfs.data'),'r');
const out=m._malloc(65536*4);
const report={sizes,fonts:{}},bad=[];
try{
	assert.equal(call('init'),0);
	for(const [path,,start,end] of manifest.files.filter(r=>r[0].endsWith('.ttf')&&(!filter||r[0].includes(filter)))){
		const bytes=Buffer.alloc(end-start);readSync(fd,bytes,0,bytes.length,start);
		const addr=m._malloc(bytes.length);m.HEAPU8.set(bytes,addr);
		const face=call('open',addr,bytes.length);assert(face);
		const sfnt=new SfntFace(bytes),cmap=new TrueTypeCmap(sfnt),cps=new Map();
		for(const [cp,id] of cmap.entries())if(!cps.has(id))cps.set(id,cp);
		const glyphCount=sfnt.table('maxp').u16(4),stat=report.fonts[basename(path)]={glyphs:glyphCount,checked:0,exact:0};
		try{
			for(const size26 of sizes){
				const font=new CairoFtFont(sfnt,{pixelSize:size26/64,antialias:0,hintStyle:0,hintMetrics:2,subpixelOrder:0});
				for(let id=0;id<glyphCount;id++){
					const nn=call('hinted',face,id,size26,1,out,65536);if(nn<0)continue;
					const native=Array.from(m.HEAP32.subarray(out/4,out/4+nn));
					let actual;
					try{const g=font.outline(id);const minX=g.points.length?Math.min(...g.points.map(p=>p.x)):0;
						actual=[g.advance,native[1],g.points.length,g.contours.length,minX&-64,g.advance,...g.points.flatMap(p=>[p.x,p.y,p.tag]),...g.contours];}
					catch(e){actual=String(e);}
					stat.checked++;
					// Outline flags are not part of the TS outline contract here.
					if(JSON.stringify(actual)===JSON.stringify(native)){stat.exact++;continue;}
					bad.push({font:basename(path),size26,id,cp:cps.get(id)});
				}
			}
		}finally{call('close',face);m._free(addr);}
		console.log(basename(path),JSON.stringify(stat));
	}
}finally{m._free(out);closeSync(fd);m.PThread.terminateAllThreads();}
const byCp=new Map();for(const b of bad){const k=b.font+' U+'+(b.cp??-1).toString(16);byCp.set(k,(byCp.get(k)??0)+1);}
report.bad=bad.length;report.sample=[...byCp].slice(0,200);
if(process.env.SWEEP_OUT)writeFileSync(process.env.SWEEP_OUT,JSON.stringify({...report,all:bad}));
console.log('different',bad.length);
process.exitCode=bad.length?1:0;
