// Verify matched terminal capture layers, never a raw-to-composited gate.
// Run against the directory containing the per-cell JSON and RGBA files
// produced by the private matched terminal browser harness.
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';

const registered=process.argv[2]==='--registered';
const directory=process.argv[registered?3:2];
assert.ok(directory,'usage: node tooling/compare-terminal-matched.mjs [--registered] CAPTURE_DIRECTORY [REFERENCE_DIRECTORY]');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const layers=['raw','client','frame'];
const count=(a,b)=>{
	assert.equal(a.length,b.length);
	let different=0;
	for(let i=0;i<a.length;i+=4)if(a.readUInt32LE(i)!==b.readUInt32LE(i))different++;
	return different;
};
// Unmasked, local top-left union of both full rectangles. Every pixel
// outside either extent but inside the other counts as different, even
// if transparent. This is a size-mismatch diagnostic, never exact parity.
function unionDifference(a,am,b,bm){
	const w=Math.max(am.w,bm.w),h=Math.max(am.h,bm.h);
	let overlapDifferent=0,extentDifferent=0;
	for(let y=0;y<h;y++)for(let x=0;x<w;x++){
		const inA=x<am.w&&y<am.h,inB=x<bm.w&&y<bm.h;
		if(inA!==inB)extentDifferent++;
		else if(inA&&a.readUInt32LE((y*am.w+x)*4)!==b.readUInt32LE((y*bm.w+x)*4))overlapDifferent++;
	}
	return {width:w,height:h,overlapDifferent,extentDifferent,
		different:overlapDifferent+extentDifferent,unionPixels:am.w*am.h+bm.w*bm.h-Math.min(am.w,bm.w)*Math.min(am.h,bm.h)};
}
// Registered GTK views have a DOM client containing a VTE canvas. The
// reference's Broadway canvas contains the entire client. Compare complete
// composited clients and frames, and only compare raw layers of equal scope.
function compareRegistered(){
	const referenceDirectory=process.argv[4]??directory;
	const states=['prompt','typed','builtin-ls','color-ls','ls','resize'];
	const reports=[];let exact=true;
	for(const engine of ['chromium','firefox'])for(const scale of [1,2]){
		const tag=engine+'-'+scale;
		const captures={};const errors=[];
		for(const [mode,dir] of [['candidate',directory],['reference',referenceDirectory]]){
			const prefix=resolve(dir,tag+'-'+mode);
			if(!existsSync(prefix+'.json')){errors.push(mode+' missing');continue;}
			const report=JSON.parse(readFileSync(prefix+'.json','utf8'));
			assert.equal(report.tag,tag);assert.equal(report.mode,mode);
			assert.equal(report.launch,'Applications > Terminal Emulator');
			if(!report.pass)errors.push(mode+' failed: '+(report.phase??'')+' '+(report.error??''));
			const steps=new Map();
			for(const step of report.steps){
				const r=step.rect;assert.equal(r.dpr,scale);
				assert.ok(r.active&&r.focus&&r.owner,tag+' '+mode+' '+step.name+' focus');
				assert.equal(r.registered,mode==='candidate');
				const data={};
				for(const layer of layers){
					const meta=step[layer];
					const dims=layer==='raw'?[r.bw,r.bh]:layer==='frame'?[Math.round(r.w*scale),Math.round(r.h*scale)]:[Math.round(r.cw*scale),Math.round(r.ch*scale)];
					assert.deepEqual([meta.w,meta.h],dims);
					const rawPath=prefix+'-'+step.name+'-'+layer+'.rgba';
					const bytes=existsSync(rawPath)?readFileSync(rawPath):gunzipSync(readFileSync(rawPath+'.gz'));
					assert.equal(bytes.length,meta.w*meta.h*4);assert.equal(sha(bytes),meta.sha);data[layer]=bytes;
				}
				assert.ok(!steps.has(step.name));steps.set(step.name,{step,data});
			}
			if(report.pass||report.lifecyclePass){
				assert.ok(report.exit&&states.every(name=>steps.has(name)));
				const initial=steps.get('prompt').step.ptys;
				assert.ok(initial.length>0);
				assert.ok(!report.exit.ptys.some(p=>initial.some(q=>p.index===q.index)));
				assert.ok(!report.exit.processes.some(p=>p.name==='xfce4-terminal'||initial.some(q=>p.pid===q.fg)));
			}
			captures[mode]={report,steps};
		}
		const row={tag,errors,states:[]};
		for(const name of states){
			const a=captures.candidate?.steps.get(name),b=captures.reference?.steps.get(name);
			if(!a||!b){row.states.push({name,exact:false,missing:!a?'candidate':'reference'});exact=false;continue;}
			const result={name,exact:true,geometry:{candidate:a.step.rect,reference:b.step.rect},layers:{}};
			const geometryKeys=['x','y','w','h','cx','cy','cw','ch'];
			result.geometryExact=geometryKeys.every(key=>a.step.rect[key]===b.step.rect[key]);
			// PIDs and PTY indices differ between implementations; compare the
			// actual input/output and winsize, not process identity numbers.
			const transcript=s=>s.ptys.map(p=>({input:p.transcript.input,output:p.transcript.output,winsize:p.winsize}));
			result.transcriptExact=JSON.stringify(transcript(a.step))===JSON.stringify(transcript(b.step));
			for(const layer of layers){
				const am=a.step[layer],bm=b.step[layer];
				if(layer==='raw'&&a.step.rawLayer!==b.step.rawLayer){result.layers.raw={comparable:false,candidate:a.step.rawLayer,reference:b.step.rawLayer};continue;}
				const sameDimensions=am.w===bm.w&&am.h===bm.h;
				const pixels=sameDimensions?count(a.data[layer],b.data[layer]):null;
				result.layers[layer]={comparable:true,candidate:[am.w,am.h],reference:[bm.w,bm.h],pixels,
					...(!sameDimensions?{unionDiagnostic:unionDifference(a.data[layer],am,b.data[layer],bm)}:{})};
				if(!sameDimensions||pixels!==0)result.exact=false;
			}
			result.exact&&=result.geometryExact&&result.transcriptExact;
			if(!result.exact)exact=false;row.states.push(result);
		}
		if(errors.length)exact=false;reports.push(row);
	}
	console.log(JSON.stringify({exact,reports},null,2));if(!exact)process.exitCode=1;
}
if(registered){compareRegistered();}else{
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
}
