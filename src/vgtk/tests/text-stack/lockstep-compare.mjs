// Whole-window screenshot comparison between the js (lockstep) and wasm
// runs of one tag and cell: natural crops, no masks or normalization.
// Usage: node lockstep-compare.mjs OUT/TAG [CELL...]
import {readFileSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {decodePng} from '../../../../tooling/cdp-browser.mjs';
const [dir,...cells]=process.argv.slice(2);
let worst=0;
for(const cell of cells.length?cells:['C1','C2','F1','F2']){
	const a=resolve(dir,cell+'-js.json'),b=resolve(dir,cell+'-wasm.json');
	if(!existsSync(a)||!existsSync(b)){console.log(cell,'missing',existsSync(a)?'':'js',existsSync(b)?'':'wasm');continue;}
	const js=JSON.parse(readFileSync(a)),wasm=JSON.parse(readFileSync(b));
	for(const [k,s] of Object.entries(js.shots)){
		const t=wasm.shots[k];if(!t){console.log(cell,k,'no wasm shot');continue;}
		if(s.sha256===t.sha256){console.log(cell,k,'exact',s.size.join('x'));continue;}
		const x=decodePng(readFileSync(resolve(dir,s.file))),y=decodePng(readFileSync(resolve(dir,t.file)));
		if(x.width!==y.width||x.height!==y.height){console.log(cell,k,'size',[x.width,x.height],[y.width,y.height]);worst=Math.max(worst,1);continue;}
		let n=0,x0=1e9,y0=1e9,x1=-1,y1=-1;
		for(let j=0;j<x.height;j++)for(let i=0;i<x.width;i++){const p=(j*x.width+i)*4;if(x.data.readUInt32LE(p)!==y.data.readUInt32LE(p)){n++;x0=Math.min(x0,i);y0=Math.min(y0,j);x1=Math.max(x1,i);y1=Math.max(y1,j);}}
		console.log(cell,k,'differ',n,'bbox',[x0,y0,x1+1,y1+1]);worst=Math.max(worst,n);
	}
}
process.exitCode=worst?1:0;
