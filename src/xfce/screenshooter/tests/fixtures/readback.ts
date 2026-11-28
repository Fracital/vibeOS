// Compare the visible canvas, readback and snapshot at each stage. A known
// nonblack RGBA frame must survive both ordinary and transferred 2D canvases.
import {snapshotCanvas,screenshotDocument} from '../../../../dom/screenshotSnapshot';
export function pixelStats(data:Uint8ClampedArray) {
	let black=0,transparent=0,opaqueBlack=0,hash=2166136261;
	for(let i=0;i<data.length;i+=4){
		const b=data[i]===0&&data[i+1]===0&&data[i+2]===0;
		if(b)black++;
		if(!data[i+3])transparent++;
		if(b&&data[i+3]===255)opaqueBlack++;
		for(let c=0;c<4;c++)hash=Math.imul(hash^data[i+c],16777619);
	}
	return {pixels:data.length/4,black,transparent,opaqueBlack,hash:(hash>>>0).toString(16)};
}
export function readCanvas(canvas:HTMLCanvasElement) {
	const ctx=canvas.getContext('2d')!;
	return {...pixelStats(ctx.getImageData(0,0,canvas.width,canvas.height).data),width:canvas.width,height:canvas.height,png:canvas.toDataURL('image/png')};
}
export async function readDesktop(compose=true) {
	const sources=[...document.querySelectorAll<HTMLCanvasElement>('canvas.vo-gtk-surface[data-gtk-shell="desktop"]')];
	const result=[];
	for(const source of sources){
		const snapshot=await snapshotCanvas(source);
		result.push({source:{...source.dataset},rect:source.getBoundingClientRect().toJSON(),...readCanvas(snapshot)});
	}
	if(!compose)return {sources:result};
	const composed=await screenshotDocument(document);
	return {sources:result,composed:{...readCanvas(composed.canvas),limitations:composed.limitations}};
}
export async function readbackFixture(scale:number) {
	const w=64*scale,h=48*scale;
	const expected=new Uint8ClampedArray(w*h*4);
	for(let y=0;y<h;y++)for(let x=0;x<w;x++){
		const i=(y*w+x)*4;
		expected.set([17+x%200,33+y%200,71+(x+y)%150,255],i);
	}
	const normal=document.createElement('canvas');normal.width=w;normal.height=h;
	normal.getContext('2d')!.putImageData(new ImageData(expected,w,h),0,0);
	const transferred=document.createElement('canvas');transferred.width=w;transferred.height=h;
	Object.assign(transferred.style,{position:'fixed',left:'0',top:'0',width:'64px',height:'48px',zIndex:'2147483647'});
	document.body.append(transferred);
	const workerSource=`onmessage=e=>{const {canvas,w,h,pixels}=e.data,ctx=canvas.getContext('2d');ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels),w,h),0,0);onmessage=()=>{const copy=new OffscreenCanvas(w,h);copy.getContext('2d').drawImage(canvas,0,0);const bitmap=copy.transferToImageBitmap();postMessage(bitmap,[bitmap]);};postMessage('painted');}`;
	const url=URL.createObjectURL(new Blob([workerSource],{type:'text/javascript'}));
	const worker=new Worker(url);
	const read=()=>new Promise<ImageBitmap>(resolve=>{worker.onmessage=e=>resolve(e.data);worker.postMessage('read');});
	try{
		const off=transferred.transferControlToOffscreen();
		await new Promise<void>(resolve=>{worker.onmessage=()=>resolve();worker.postMessage({canvas:off,w,h,pixels:expected.buffer},[off]);});
		// Exactly the production Worker snapshot contract.
		Object.assign(transferred,{vibeosSnapshot:read});
		await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
		const a=await snapshotCanvas(normal),b=await snapshotCanvas(transferred);
		const compare=(canvas:HTMLCanvasElement)=>{
			const bytes=canvas.getContext('2d')!.getImageData(0,0,w,h).data;
			let differing=0;
			for(let i=0;i<bytes.length;i+=4)if(bytes[i]!==expected[i]||bytes[i+1]!==expected[i+1]||bytes[i+2]!==expected[i+2]||bytes[i+3]!==expected[i+3])differing++;
			const stats=readCanvas(canvas);
			if(differing||stats.black||stats.transparent)throw Error('nonblack fixture readback failed: '+JSON.stringify({...stats,differing,png:undefined}));
			return {...stats,differing};
		};
		const results={expected:pixelStats(expected),normal:compare(a),transferred:compare(b)};
		return results;
	}finally{worker.terminate();URL.revokeObjectURL(url);transferred.remove();}
}

export async function replayPackets(files:string[]){
	const frame=document.createElement('iframe');
	frame.style.cssText='position:absolute;left:-5000px;top:0;width:1px;height:1px';
	document.body.append(frame);
	const doc=frame.contentDocument!;
	const load=(src:string)=>new Promise<void>((resolve,reject)=>{const script=doc.createElement('script');script.src=src;script.onload=()=>resolve();script.onerror=reject;doc.head.append(script);});
	try{
		const base='/native/v/0a2a5de8c9da0b53/';
		await load(base+'rawinflate.min.js');await load(base+'broadway.js');
		const win=frame.contentWindow as any;
		const canvas=doc.createElement('canvas');const id=1;
		win.surfaces[id]={id,canvas,imageData:null};
		const results=[];
		for(const file of files){
			const [,seq,w,h,op]=file.replace('.bin','').split('-');
			if(canvas.width!==Number(w))canvas.width=Number(w);
			if(canvas.height!==Number(h))canvas.height=Number(h);
			const data=new Uint8Array(await (await fetch('/screenshooter-test/packet/'+file)).arrayBuffer());
			win.cmdPutBuffer(id,Number(w),Number(h),data,op==='B');
			results.push({file,seq:Number(seq),...readCanvas(canvas)});
		}
		return results;
	}finally{frame.remove();}
}
Object.assign(globalThis,{screenshooterReadback:{readDesktop,readbackFixture,replayPackets}});
