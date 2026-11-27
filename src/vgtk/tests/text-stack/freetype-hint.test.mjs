import assert from 'node:assert/strict';
import {readFileSync,openSync,readSync,closeSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [oracle,compiled,root]=process.argv.slice(2);
const load=name=>import(pathToFileURL(resolve(compiled,name)).href);
const {SfntFace}=await load('ttload.js');
const {TTInterpreter}=await load('ttinterp.js');
const {ttLoadHintedGlyph}=await load('ttgload.js');
const expected=JSON.parse(readFileSync(new URL('./expected.json',import.meta.url)));
const manifest=readFileSync(resolve(root,'rootfs.json'));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
assert.equal(sha(manifest),expected.provenance.rootfsManifestSha256);
const details=JSON.parse(readFileSync(new URL('./expected.details.json',import.meta.url)));
const glyphs=new Map();
for(const {details:d} of details)if(d)for(const l of d.lines)for(const r of l.runs){
 const ids=glyphs.get(r.file)??new Set();for(const g of r.glyphs)if(g[9])ids.add(g[0]);glyphs.set(r.file,ids);
}
const m=await (await import(pathToFileURL(resolve(oracle)).href)).default();
const call=(name,...args)=>m.ccall('ft_test_'+name,'number',args.map(()=> 'number'),args);
const fd=openSync(resolve(root,'rootfs.data'),'r');
const out=m._malloc(65536*4);
let count=0, glyphCount=0;
try{
	assert.equal(call('init'),0);
	for(const [path,,start,end] of JSON.parse(manifest).files.filter(r=>r[0].endsWith('.ttf'))){
		const bytes=Buffer.alloc(end-start);assert.equal(readSync(fd,bytes,0,bytes.length,start),bytes.length);
		assert.equal(sha(bytes),expected.provenance.fontTree.find(row=>row.path===path).sha256);
		const addr=m._malloc(bytes.length);m.HEAPU8.set(bytes,addr);
		const face=call('open',addr,bytes.length);assert(face);
		try{
			const sfnt=new SfntFace(bytes);
			for(const size26 of [512,853,1024,1707,2048,4096,8192])for(const mode of [0,2,3,4]){
				const n=call('prep',face,size26,mode,out,65536);assert(n>0);
				const native=Array.from(m.HEAP32.subarray(out/4,out/4+n));
				const vm=new TTInterpreter(sfnt);vm.prepare(size26,mode);
				assert.deepEqual(vm.prepState(),native,path+' prep '+size26+' mode '+mode);
				count++;
				for(const id of glyphs.get(path)??[]){
					const n=call('hinted',face,id,size26,mode,out,65536);assert(n>0);
					const native=Array.from(m.HEAP32.subarray(out/4,out/4+n));
					const g=ttLoadHintedGlyph(sfnt,id,vm);
					const minX=g.points.length?Math.min(...g.points.map(p=>p.x)):0;
					const actual=[(g.advance+32)&-64,g.flags,g.points.length,g.contours.length,minX&-64,(g.advance+32)&-64,...g.points.flatMap(p=>[p.x,p.y,p.tag]),...g.contours];
					assert.deepEqual(actual,native,path+' glyph '+id+' size '+size26+' mode '+mode);
					glyphCount++;
				}
			}
		}finally{call('close',face);m._free(addr);}
	}
	console.log(count+' exact native prep states; '+glyphCount+' hinted glyphs');
}finally{m._free(out);closeSync(fd);m.PThread.terminateAllThreads();}
