// Verify matched terminal capture layers, never a raw-to-composited gate.
// Run against the directory containing the per-cell JSON and RGBA files
// produced by the private matched terminal browser harness.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';

const directory=process.argv[2];
assert.ok(directory,'usage: node tooling/compare-terminal-matched.mjs CAPTURE_DIRECTORY');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const layers=['raw','client','frame'];
const count=(a,b)=>{
	assert.equal(a.length,b.length);
	let different=0;
	for(let i=0;i<a.length;i+=4)if(a.readUInt32LE(i)!==b.readUInt32LE(i))different++;
	return different;
};
const reports=[];
let exact=true;
for(const engine of ['chromium','firefox'])for(const scale of [1,2]){
	const tag=engine+'-'+scale;
	const file=suffix=>resolve(directory,tag+suffix);
	const report=JSON.parse(readFileSync(file('.json'),'utf8'));
	assert.equal(report.tag,tag);
	assert.ok(report.candidate&&!report.candidateError&&report.reference&&!report.referenceError);
	assert.ok(report.candidate.js&&!report.candidate.jsError);
	const candidate=report.candidate,reference=report.reference,js=candidate.js;
	assert.ok(report.outputExact);
	assert.equal(candidate.bytes,reference.bytes);
	assert.equal(js.bytes,reference.bytes);
	for(const capture of [candidate,reference,js]){
		const r=capture.rect;
		assert.ok(r.active&&r.focus&&r.owner,tag+' must have trusted client focus');
		assert.equal(r.dpr,scale);
		assert.deepEqual([r.x,r.y,r.w,r.h,r.cx,r.cy,r.cw,r.ch],
			[reference.rect.x,reference.rect.y,reference.rect.w,reference.rect.h,reference.rect.cx,reference.rect.cy,reference.rect.cw,reference.rect.ch]);
	}
	const captures={};
	for(const [name,capture] of [['candidate',candidate],['reference',reference],['js',js]]){
		captures[name]={};
		for(const layer of layers){
			const meta=capture[layer],rect=capture.rect;
			const width=(layer==='frame'?rect.w:rect.cw)*scale;
			const height=(layer==='frame'?rect.h:rect.ch)*scale;
			assert.deepEqual([meta.w,meta.h],[width,height],tag+' '+name+' '+layer+' dimensions');
			const bytes=readFileSync(file('-'+name+'-'+layer+'.rgba'));
			assert.equal(bytes.length,width*height*4);
			assert.equal(sha(bytes),meta.sha,tag+' '+name+' '+layer+' hash');
			captures[name][layer]=bytes;
		}
	}
	const row={tag,clientPixels:reference.raw.w*reference.raw.h,framePixels:reference.frame.w*reference.frame.h};
	for(const layer of layers){
		row['wasm_'+layer]=count(captures.candidate[layer],captures.reference[layer]);
		row['js_'+layer]=count(captures.js[layer],captures.reference[layer]);
		if(row['wasm_'+layer]||row['js_'+layer])exact=false;
	}
	// The self-comparison is diagnostic only, and never enters the exact gate.
	for(const name of ['candidate','reference','js'])
		row[name+'_raw_vs_composited']=count(captures[name].raw,captures[name].client);
	reports.push(row);
}
console.log(JSON.stringify({exact,reports},null,2));
if(!exact)process.exitCode=1;
