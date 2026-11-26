// Compare the settled real-session captures without masks or normalization.
// Usage: node settled-compare.mjs REF_CAPTURE_DIR CANDIDATE_CAPTURE_DIR wasm|native
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {comparePixels,readScreenshot} from './compare-pixels.mjs';

const [reference,candidate,mode='wasm']=process.argv.slice(2);
assert.ok(reference&&candidate&&['wasm','native'].includes(mode),'reference directory, candidate directory and mode required');
const json=async path=>JSON.parse(await readFile(path,'utf8'));
const rows=[];
let exact=0;
for(const engine of ['Chromium','Firefox'])for(const dpr of [1,2])for(const scene of ['expanded','collapsed']){
	const name=engine+'-'+dpr+'x-'+scene;
	const r=join(reference,'wasm-'+name),c=join(candidate,mode+'-'+name);
	const row={engine,dpr,scene,mode};
	try{
		const [ref,test]=await Promise.all([json(r+'.json'),json(c+'.json')]);
		for(const [capture,expectedMode] of [[ref,'wasm'],[test,mode]]){
			assert.equal(capture.mode,expectedMode);
			assert.equal(capture.engine,engine);assert.equal(capture.dpr,dpr);assert.equal(capture.scene,scene);
			assert.equal(capture.animations,0);assert.ok(capture.focusOwner);assert.ok(capture.window.active);
			if(engine==='Firefox')assert.equal(capture.headed,true);
			assert.equal(capture.window.native,expectedMode==='native');
			assert.ok(capture.window.pid>0);
			const owner=capture.processes.find(p=>p.pid===capture.window.pid);
			assert.ok(owner,'actual kernel PID owns capture');
			if(expectedMode==='native'){
				assert.equal(owner.runtime,'js');assert.ok(capture.processes.every(p=>p.runtime==='js'));
				assert.equal(capture.window.backing,null);
			}else assert.ok(capture.window.backing,'actual guest canvas');
		}
		for(const part of ['client','frame','viewport']){
			const [a,b]=await Promise.all([readFile(r+'-'+part+'.png'),readFile(c+'-'+part+'.png')]);
			row[part]=comparePixels(readScreenshot(a),readScreenshot(b)).result;
		}
		row.exact=row.client.identical&&row.frame.identical;
		if(row.exact)exact++;
	}catch(error){row.error=String(error);row.exact=false;}
	rows.push(row);
}
console.log(JSON.stringify({mode,exact,total:rows.length,rows},null,2));
process.exitCode=exact===rows.length?0:1;
