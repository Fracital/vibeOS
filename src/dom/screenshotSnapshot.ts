// Lossless, opt-in extensions to the legacy snapshot renderer. No live DOM mutation.

type DisplayCanvas = HTMLCanvasElement & {
	vibeosSnapshot?: (width:number,height:number,sample?:boolean)=>Promise<ImageBitmap|null>;
};
export interface ScreenshotSnapshot {
	canvas:HTMLCanvasElement;
	limitations:string[];
}
const createCanvas=(doc:Document,width:number,height:number):HTMLCanvasElement=>{
	const canvas=doc.createElement('canvas');
	canvas.width=width;canvas.height=height;
	return canvas;
};
export async function snapshotCanvas(source:DisplayCanvas):Promise<HTMLCanvasElement>{
	const canvas=createCanvas(source.ownerDocument,source.width,source.height);
	const ctx=canvas.getContext('2d')!;
	// Broadway canvases are transferred to the display Worker. Its existing read
	// API returns the full framebuffer at native dimensions, never a sample.
	if(source.vibeosSnapshot){
		const image=await source.vibeosSnapshot(source.width,source.height,false);
		if(!image)throw Error('Display Worker did not return framebuffer');
		try{
			if(image.width!==source.width||image.height!==source.height)throw Error('Display Worker framebuffer dimensions changed');
			ctx.drawImage(image,0,0);
		}finally{image.close();}
	}else ctx.drawImage(source,0,0);
	return canvas;
}
function allElements(root:Element|ShadowRoot):Element[]{
	const result:Element[]=[];
	const visit=(node:Element|ShadowRoot)=>{
		for(const child of Array.from(node.children)){
			result.push(child);
			if(child.shadowRoot)visit(child.shadowRoot);
			visit(child);
		}
	};
	if(root.nodeType===1)result.push(root as Element);
	visit(root);
	return result;
}
function styleCopy(source:Element,target:Element):void{
	const style=source.ownerDocument.defaultView!.getComputedStyle(source);
	const value=Array.from(style,property=>property+':'+style.getPropertyValue(property)+' !important').join(';');
	target.setAttribute('style',value);
}
function pngImage(source:Element,data:string|null):HTMLImageElement{
	const image=source.ownerDocument.createElement('img'),rect=source.getBoundingClientRect();
	styleCopy(source,image);
	image.removeAttribute('srcset');
	if(data)image.src=data;
	image.style.setProperty('width',rect.width+'px','important');
	image.style.setProperty('height',rect.height+'px','important');
	image.style.setProperty('object-fit','fill','important');
	return image;
}
function setScroll(source:Element,copy:Element):void{
	if(!source.scrollTop&&!source.scrollLeft)return;
	const view=source.ownerDocument.defaultView!,style=view.getComputedStyle(source);
	if(style.display==='contents'||source.localName==='html'||source.localName==='body')return;
	const target=copy as HTMLElement;
	const inner=source.ownerDocument.createElement('div');
	for(const property of ['display','flex-direction','flex-wrap','align-items','align-content','justify-content','gap','row-gap','column-gap','grid-template-columns','grid-template-rows','grid-auto-flow','grid-auto-columns','grid-auto-rows','direction','writing-mode']){
		inner.style.setProperty(property,style.getPropertyValue(property));
	}
	inner.style.position='relative';
	inner.style.left=-source.scrollLeft+'px';
	inner.style.top=-source.scrollTop+'px';
	inner.style.width=source.scrollWidth+'px';
	inner.style.minHeight=source.scrollHeight+'px';
	inner.style.boxSizing='border-box';
	while(copy.firstChild)inner.append(copy.firstChild);
	copy.append(inner);
	target.style.setProperty('display','block','important');
	target.style.setProperty('overflow','hidden','important');
	target.style.setProperty('width',style.width,'important');
	target.style.setProperty('height',style.height,'important');
}
async function captureDocument(doc:Document,scale:number,seen:Set<Document>,limitations:Set<string>):Promise<HTMLCanvasElement>{
	if(seen.has(doc))throw Error('Recursive frame');
	seen.add(doc);
	try{
		await globalThis.vibeosSnapshot.snapshotGather(doc);
		const raster=new Map<Element,string|null>();
		const elements=allElements(doc.documentElement);
		// Capture transferred Broadway surfaces via the display Worker before the
		// clone walk. Other raster content uses PNG, never the legacy lossy WebP.
		for(const el of elements){
			const tag=el.localName;
			if(!['img','canvas','video','iframe','frame'].includes(tag))continue;
			const bounds=el.getBoundingClientRect();
			if(bounds.width<=0||bounds.height<=0||doc.defaultView!.getComputedStyle(el).visibility==='hidden')continue;
			try{
				let canvas:HTMLCanvasElement;
				if(tag==='iframe'||tag==='frame'){
					const nested=(el as HTMLIFrameElement).contentDocument;
					if(!nested||!nested.defaultView)throw Error('inaccessible frame');
					canvas=await captureDocument(nested,scale,seen,limitations);
				}else if(tag==='canvas')canvas=await snapshotCanvas(el as DisplayCanvas);
				else{
					const image=el as HTMLImageElement|HTMLVideoElement;
					const w=tag==='img'?(image as HTMLImageElement).naturalWidth:(image as HTMLVideoElement).videoWidth;
					const h=tag==='img'?(image as HTMLImageElement).naturalHeight:(image as HTMLVideoElement).videoHeight;
					if(!w||!h)throw Error('image not decoded');
					canvas=createCanvas(doc,w,h);
					canvas.getContext('2d')!.drawImage(image,0,0);
				}
				raster.set(el,canvas.toDataURL('image/png'));
			}catch{
				limitations.add('Unreadable or unavailable '+tag+' pixels');
				raster.set(el,null);
			}
		}
		const cloneShadowNode=(node:Node):Node=>{
			if(node.nodeType!==1)return node.cloneNode(false);
			const el=node as Element;
			if(el.localName==='slot'){
				const slot=el as HTMLSlotElement,wrapper=doc.createElement('span');
				wrapper.style.display='contents';
				const assigned=slot.assignedNodes({flatten:true});
				for(const child of assigned.length?assigned:Array.from(slot.childNodes))wrapper.append(cloneShadowNode(child));
				return wrapper;
			}
			if(['script','noscript','style','link','template'].includes(el.localName))return doc.createTextNode('');
			if(raster.has(el))return pngImage(el,raster.get(el)??null);
			const clone=el.cloneNode(false) as Element;
			styleCopy(el,clone);
			if(el.localName==='input'){
				const input=el as HTMLInputElement;
				if(input.type!=='file')clone.setAttribute('value',input.value);
				if(input.checked)clone.setAttribute('checked','');else clone.removeAttribute('checked');
			}
			if(el.localName==='textarea')clone.textContent=(el as HTMLTextAreaElement).value;
			else for(const child of Array.from((el.shadowRoot??el).childNodes))clone.append(cloneShadowNode(child));
			if(el.localName==='select')Array.from((el as HTMLSelectElement).options).forEach((option,i)=>{
				(clone as HTMLSelectElement).options[i]?.toggleAttribute('selected',option.selected);
			});
			setScroll(el,clone);
			return clone;
		};
		const prepareClone=(live:Element,copy:Element)=>{
			const walk=(source:Element,target:Element)=>{
				if(source.localName==='iframe'||source.localName==='frame'||source.localName==='canvas'||source.localName==='video'){
					// Replaced elements must carry their native PNG rather than a CSS
					// background; copied canvas backing stores are blank.
					target.replaceWith(pngImage(source,raster.get(source)??null));
					return;
				}
				if(source.shadowRoot){
					target.replaceChildren(...Array.from(source.shadowRoot.childNodes,cloneShadowNode));
				}else{
					const pairs=Array.from(source.children).map((child,i)=>[child,target.children[i]] as const);
					for(const [child,twin] of pairs)if(twin)walk(child,twin);
				}
				setScroll(source,target);
			};
			walk(live,copy);
		};
		const canvas=createCanvas(doc,1,1);
		await globalThis.vibeosSnapshot.pageSnapshot(doc,canvas,{scale,pixels:el=>raster.get(el)??null,prepareClone});
		return canvas;
	}finally{seen.delete(doc);}
}
export async function screenshotDocument(doc:Document,scale=doc.defaultView?.devicePixelRatio??1):Promise<ScreenshotSnapshot>{
	if(!Number.isFinite(scale)||scale<=0)throw new RangeError('Invalid snapshot scale');
	if(!globalThis.vibeosSnapshot)await import('../desktop/snapshot.ts?capture');
	const limitations=new Set<string>();
	const canvas=await captureDocument(doc,scale,new Set(),limitations);
	return {canvas,limitations:[...limitations]};
}
export function cropScreenshot(source:HTMLCanvasElement,rect:{x:number;y:number;width:number;height:number},scale:number):HTMLCanvasElement{
	const x=Math.round(rect.x*scale),y=Math.round(rect.y*scale);
	const w=Math.round((rect.x+rect.width)*scale)-x,h=Math.round((rect.y+rect.height)*scale)-y;
	if(w<=0||h<=0||x<0||y<0||x+w>source.width||y+h>source.height)throw new RangeError('Capture outside framebuffer');
	const canvas=createCanvas(source.ownerDocument,w,h);
	canvas.getContext('2d')!.drawImage(source,x,y,w,h,0,0,w,h);
	return canvas;
}
export async function screenshotPng(canvas:HTMLCanvasElement):Promise<Uint8Array>{
	const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(Error('PNG encoding failed')),'image/png'));
	return new Uint8Array(await blob.arrayBuffer());
}
