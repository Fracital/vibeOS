// Analyze saved captures without launching a browser. The threshold is
// diagnostic only, not the exact RGBA acceptance comparator.
import { readFileSync } from 'node:fs';
import { decodePng } from '../../../../tooling/cdp-browser.mjs';
const dir=process.argv[2] ?? '.parity/session-evidence';
const images=Object.fromEntries(['wasm','native-before-font','native'].map(name=>[name,decodePng(readFileSync(dir+'/chromium-1x-'+name+'.png'))]));
function glyphs(image, x0,y0,x1,y1,threshold=100) {
	const coords=[];
	for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
		const i=(y*image.width+x)*4;
		const [r,g,b,a]=image.data.subarray(i,i+4);
		if(a===255&&Math.max(r,g,b)<threshold)coords.push([x,y]);
	}
	if(!coords.length)throw Error('No glyphs');
	const xs=coords.map(p=>p[0]),ys=coords.map(p=>p[1]);
	const minX=Math.min(...xs), minY=Math.min(...ys),maxX=Math.max(...xs),maxY=Math.max(...ys);
	const rows=Array.from({length:maxY-minY+1},(_,i)=>coords.filter(p=>p[1]===minY+i).length);
	return {x:minX,y:minY,width:maxX-minX+1,height:maxY-minY+1,ink:coords.length,rows,mask:new Set(coords.map(([x,y])=>(x-minX)+','+(y-minY)))};
}
const areas={
	wasm:[[30,8,316,34],[23,106,107,131],[264,156,339,179]],
	'native-before-font':[[30,8,324,35],[25,104,114,130],[255,152,340,175]],
	native:[[30,8,290,35],[25,104,104,130],[229,152,308,175]],
};
const data={};
for(const [name,im] of Object.entries(images)){
	data[name]={allocation:[im.width,im.height]};
	for(const [i,label] of ['title','logout','cancel'].entries()){
		const {mask,...g}=glyphs(im,...areas[name][i]);
		data[name][label]=g;
		if(name!=='wasm'){
			const ref=glyphs(images.wasm,...areas.wasm[i]);
			let common=0;for(const p of mask)if(ref.mask.has(p))common++;
			g.alignedInkXor=mask.size+ref.mask.size-2*common;
		}
	}
}
console.log(JSON.stringify(data,null,2));
