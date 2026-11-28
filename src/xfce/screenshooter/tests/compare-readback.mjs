// Compare the same static desktop in the pinned default guest profile.
// This is a regression test, not a production heuristic: a user may select
// a black wallpaper. Live-vs-capture must match even when the live page is black.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFile} from 'node:fs/promises';
import sharp from 'sharp';
const dir=process.argv[2];
assert.ok(dir,'usage: node compare-readback.mjs <readback evidence directory>');
const raw=async file=>sharp(join(dir,file)).ensureAlpha().raw().toBuffer({resolveWithObject:true});
async function compare(left,right){
	const a=await raw(left),b=await raw(right);
	assert.deepEqual([a.info.width,a.info.height,a.info.channels],[b.info.width,b.info.height,b.info.channels]);
	let differing=0,blackA=0,blackB=0;
	for(let i=0;i<a.data.length;i+=4){
		if(a.data[i]!==b.data[i]||a.data[i+1]!==b.data[i+1]||a.data[i+2]!==b.data[i+2]||a.data[i+3]!==b.data[i+3])differing++;
		if(a.data[i]===0&&a.data[i+1]===0&&a.data[i+2]===0&&a.data[i+3]===255)blackA++;
		if(b.data[i]===0&&b.data[i+1]===0&&b.data[i+2]===0&&b.data[i+3]===255)blackB++;
	}
	return {left,right,width:a.info.width,height:a.info.height,pixels:a.data.length/4,differing,blackA,blackB};
}
const results=[];
for(const dpr of [1,2]){
	const chromium='chromium-'+dpr+'x-initial';
	const page='firefox-'+dpr+'x-page-initial';
	for(const name of [chromium,page,'firefox-'+dpr+'x-initial','firefox-'+dpr+'x-resized']){
		const result=await compare(name+'-live.png',name+'-composed.png');
		results.push({kind:'capture-matches-live',...result});
	}
	const control=await compare(chromium+'-surface-0.png',page+'-surface-0.png');
	results.push({kind:'cross-engine-page-control',...control});
	// A known nonblack default framebuffer must exactly match in the Worker.
	// DPR2 after changing viewport may have a different backing size if the
	// product failed to deliver a new frame; compare the CSS-sized full image
	// only when the actual native sizes match. A dimension mismatch is failure.
	const worker='firefox-'+dpr+'x-initial-surface-0.png';
	try{results.push({kind:'worker-default-frame-regression',...await compare(chromium+'-surface-0.png',worker)});}
	catch(error){results.push({kind:'worker-default-frame-regression',left:chromium+'-surface-0.png',right:worker,error:String(error.message)});}
}
await writeFile(join(dir,'readback-regression.json'),JSON.stringify(results,null,2)+'\n');
for(const result of results)console.log(JSON.stringify(result));
const failed=results.filter(result=>result.error||result.differing!==0);
assert.equal(failed.length,0,'Exact RGBA regression failed: '+JSON.stringify(failed));
