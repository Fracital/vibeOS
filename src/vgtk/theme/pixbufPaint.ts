// gdk/gdkcairo.c:gdk_cairo_surface_paint_pixbuf and pixman OVER.
// A native-size guest PNG can be composited against a known opaque CSS
// backdrop before browser upload. This avoids a second, browser-specific
// alpha rounding operation. No inferred colors or screen pixels are used.
// The pixops chunk must stay dependency-free. The opted-in client producer
// installs these callbacks without importing desktop code into that chunk.

const vgtkContainerSelector = '[data-vgtk], .g-menubar, .menubar, .vgtk-menu-surface, [data-native-port]';

// Software canvas painters exist for pixel-by-pixel Broadway parity tests.
// By default vgtk renders pure native DOM/CSS; pass ?native-canvas-paint=1
// to opt back into software canvas overlays.
export function canvasPaintEnabled(doc?: Document | null): boolean {
	try {
		const search = doc?.defaultView?.location?.search ?? '';
		return new URLSearchParams(search).get('native-canvas-paint') === '1';
	} catch {
		return false;
	}
}

export interface FrameDomCache {
	style(el: HTMLElement): CSSStyleDeclaration;
	rect(el: HTMLElement): DOMRect;
}

export function createFrameDomCache(win: Window): FrameDomCache {
	const styles = new WeakMap<HTMLElement, CSSStyleDeclaration>();
	const rects = new WeakMap<HTMLElement, DOMRect>();
	return {
		style(el: HTMLElement): CSSStyleDeclaration {
			let value = styles.get(el);
			if (!value) {
				value = win.getComputedStyle(el);
				styles.set(el, value);
			}
			return value;
		},
		rect(el: HTMLElement): DOMRect {
			let value = rects.get(el);
			if (!value) {
				value = el.getBoundingClientRect();
				rects.set(el, value);
			}
			return value;
		},
	};
}

function isMeasureClone(node: Node): boolean {
	return node instanceof Element && node.hasAttribute('data-vgtk-measure-clone');
}

function elementIsOrHasVgtk(node: Node): boolean {
	if (!(node instanceof Element)) return false;
	if (isMeasureClone(node)) return false;
	if (node.tagName === 'STYLE' || node.tagName === 'LINK') return true;
	if (node.tagName === 'CANVAS' && node.getAttribute('aria-hidden') === 'true') return false;
	return node.matches(vgtkContainerSelector) || node.querySelector(vgtkContainerSelector) !== null;
}

export function painterEventRelevant(
	event: Event,
	hasTargets: () => boolean,
	scopeSelector = vgtkContainerSelector,
): boolean {
	if (!hasTargets()) return false;
	const target = event.target;
	if (!(target instanceof Element)) return false;
	if (target.closest(scopeSelector)) return true;
	const related = (event as PointerEvent | FocusEvent).relatedTarget;
	return related instanceof Element && related.closest(scopeSelector) !== null;
}

export function painterMutationRelevant(
	records: readonly MutationRecord[],
	doc: Document,
	hasTargets: () => boolean,
	options?: { characterData?: boolean },
): boolean {
	const dpr = doc.defaultView?.devicePixelRatio ?? 1;
	const integerDpr = Number.isInteger(dpr);
	for (const record of records) {
		if (record.type === 'childList') {
			for (const node of record.addedNodes) {
				if (isMeasureClone(node)) continue;
				if (elementIsOrHasVgtk(node)) return true;
			}
			for (const node of record.removedNodes) {
				if (isMeasureClone(node)) continue;
				if (hasTargets() || elementIsOrHasVgtk(node)) return true;
			}
			continue;
		}
		if (record.type === 'characterData') {
			if (!options?.characterData || !hasTargets()) continue;
			const parent = record.target.parentElement;
			if (parent && parent.closest('[data-vgtk-measure-clone]')) continue;
			if (parent && parent.closest(vgtkContainerSelector)) return true;
			continue;
		}
		const target = record.target;
		if (!(target instanceof Element)) continue;
		if (target.closest('[data-vgtk-measure-clone]')) continue;
		// Integer-pixel translation of a desktop frame during drag does not alter GTK geometry or pixels.
		if (
			integerDpr &&
			record.attributeName === 'style' &&
			target.classList.contains('vo-window') &&
			target.classList.contains('vo-xfwm-moving')
		) {
			continue;
		}
		if (target === doc.documentElement || target === doc.body || target === doc.head) return true;
		if (!hasTargets()) {
			if (elementIsOrHasVgtk(target)) return true;
			continue;
		}
		if (target.closest(vgtkContainerSelector) || elementIsOrHasVgtk(target)) return true;
	}
	return false;
}
let clientRasterPublisher:{publish(canvas:HTMLCanvasElement,rgba:Uint8Array|Uint8ClampedArray):void;clear(canvas:HTMLCanvasElement):void}|undefined;
export function setPixbufRasterPublisher(publisher:typeof clientRasterPublisher):void{clientRasterPublisher=publisher;}
export interface Pixbuf {width:number;height:number;data:Uint8Array;hasAlpha?:boolean;}
type RGB=readonly [number,number,number];
type SymbolicPalette={foreground:RGB;success:RGB;warning:RGB;error:RGB;alpha:number};
export function multiplyByte(c:number,a:number):number {
	const t=c*a+0x80;return ((t>>8)+t)>>8;
}
export function compositePixbuf(pixbuf:Pixbuf,backdrop:RGB,symbolic?:RGB):Uint8ClampedArray<ArrayBuffer>{
	const out=new Uint8ClampedArray(pixbuf.data.length);
	for(let i=0;i<out.length;i+=4){
		const a=pixbuf.data[i+3];
		for(let c=0;c<3;c++)out[i+c]=multiplyByte(symbolic?.[c]??pixbuf.data[i+c],a)+multiplyByte(backdrop[c],255-a);
		out[i+3]=255;
	}
	return out;
}
// gtk_icon_theme_color_symbolic_pixbuf: PNG channels are palette weights,
 // not the rendered color. Apply after GTK_ICON_LOOKUP_FORCE_SIZE scaling.
export function colorSymbolicPixbuf(p:Pixbuf,palette:SymbolicPalette):Pixbuf{
	const data=new Uint8Array(p.data.length);
	for(let i=0;i<data.length;i+=4){
		const [r,g,b,a]=p.data.subarray(i,i+4);
		data[i+3]=Math.trunc(a*palette.alpha/255);
		if(!a)continue;
		for(let k=0;k<3;k++)data[i+k]=Math.trunc((palette.foreground[k]*(255-r-g-b)+palette.success[k]*r+palette.warning[k]*g+palette.error[k]*b)/255);
	}
	return {...p,data,hasAlpha:true};
}
const limit=1024*1024;
// Decode the straight (not canvas-round-tripped) PNG channels. Only
// eight-bit RGB/RGBA/indexed PNG (including Adam7) is admitted. Unsupported
// formats and profiles retain the browser image path, without parity claims.
export async function decodePixbufPng(bytes:Uint8Array,options:{allowProfile?:boolean;maxPixels?:number;maxBytes?:number}={}):Promise<Pixbuf>{
	if(bytes.length>(options.maxBytes??limit)||bytes.length<33||[137,80,78,71,13,10,26,10].some((b,i)=>bytes[i]!==b))throw Error('Unsupported pixbuf PNG');
	const dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
	let width=0,height=0,type=-1,channels=0,interlace=0,ended=false,header=false,palette:Uint8Array|undefined,alpha:Uint8Array|undefined;
	const parts:Uint8Array<ArrayBuffer>[]=[];
	for(let p=8;p+12<=bytes.length;){
		const length=dv.getUint32(p),end=p+12+length;
		if(end>bytes.length)throw Error('Truncated PNG');
		const name=String.fromCharCode(...bytes.subarray(p+4,p+8)),data=bytes.subarray(p+8,end-4);
		if(!header&&name!=='IHDR')throw Error('Missing PNG header');
		if(name==='IHDR'){
			if(header||length!==13)throw Error('Invalid PNG header');
			header=true;width=dv.getUint32(p+8);height=dv.getUint32(p+12);type=data[9];channels=type===6?4:type===2?3:type===3?1:0;interlace=data[12];
			if(!width||!height||width*height>(options.maxPixels??limit/4)||data[8]!==8||!channels||data[10]||data[11]||interlace>1)throw Error('Unsupported PNG format');
		}else if(name==='IDAT')parts.push(new Uint8Array(data));
		else if(name==='PLTE')palette=data;
		else if(name==='tRNS')alpha=data;
		else if(name==='IEND'){ended=true;break;}
		else if((!options.allowProfile&&(name==='iCCP'||name==='gAMA'||name==='cHRM'))||name==='acTL'||!(name.charCodeAt(0)&32))throw Error('Unsupported PNG profile or chunk');
		p=end;
	}
	if(!ended||!parts.length||(type===3&&(!palette||palette.length%3||palette.length>768))||(type!==3&&alpha))throw Error('Unsupported PNG data');
	// Fast native decode for large opaque 8-bit RGB/RGBA PNGs (e.g. desktop
	// wallpapers): when every pixel has alpha=255, canvas premultiplication is
	// the identity function and colorSpaceConversion:'none' preserves exact raw
	// PNG channel bytes. For RGBA (type===6), verify every pixel is opaque
	// before accepting; any translucent pixel falls back to the pure-JS decoder.
	if((type===2||type===6)&&width*height>=16384&&typeof createImageBitmap==='function'&&typeof OffscreenCanvas==='function'){
		try{
			const blobPart=bytes.buffer instanceof ArrayBuffer?bytes as Uint8Array<ArrayBuffer>:new Uint8Array(bytes);
			const bmp=await createImageBitmap(new Blob([blobPart],{type:'image/png'}),{colorSpaceConversion:'none',premultiplyAlpha:'none'});
			try{
				if(bmp.width===width&&bmp.height===height){
					const canvas=new OffscreenCanvas(width,height);
					const ctx=canvas.getContext('2d',{willReadFrequently:true});
					if(ctx){
						ctx.drawImage(bmp,0,0);
						const img=ctx.getImageData(0,0,width,height);
						const out=new Uint8Array(img.data.buffer,img.data.byteOffset,img.data.byteLength);
						let opaque=true;
						if(type===6){
							for(let i=3,len=out.length;i<len;i+=4)if(out[i]!==255){opaque=false;break;}
						}
						if(opaque)return {width,height,data:out,hasAlpha:type===6};
					}
				}
			}finally{bmp.close();}
		}catch{/* fall back to pure-JS decoder */}
	}
	// PNG Adam7: each pass is a separate filtered subimage.
	const pattern=interlace?[[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]]:[[0,0,1,1]];
	const passes=pattern.map(([x,y,dx,dy])=>({x,y,dx,dy,w:Math.max(0,Math.ceil((width-x)/dx)),h:Math.max(0,Math.ceil((height-y)/dy))})).filter(p=>p.w&&p.h);
	const raw=new Uint8Array(passes.reduce((n,p)=>n+(p.w*channels+1)*p.h,0));
	const reader=new Blob(parts).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
	let used=0;
	try{for(;;){const {done,value}=await reader.read();if(done)break;if(used+value.length>raw.length)throw Error('PNG inflated size');raw.set(value,used);used+=value.length;}}
	finally{await reader.cancel().catch(()=>{});}
	if(used!==raw.length)throw Error('Truncated PNG data');
	const data=new Uint8Array(width*height*4);
	let offset=0;
	for(const pass of passes){
		const pw=pass.w,stride=pw*channels;
		let prior=new Uint8Array(stride),line=new Uint8Array(stride);
		for(let y=0;y<pass.h;y++){
			const filter=raw[offset++];if(filter>4)throw Error('Invalid PNG filter');
			if(filter===0){
				line.set(raw.subarray(offset,offset+stride));
				offset+=stride;
			}else if(filter===1){
				for(let x=0;x<channels;x++)line[x]=raw[offset++];
				for(let x=channels;x<stride;x++)line[x]=(raw[offset++]+line[x-channels])&255;
			}else if(filter===2){
				for(let x=0;x<stride;x++)line[x]=(raw[offset++]+prior[x])&255;
			}else if(filter===3){
				for(let x=0;x<channels;x++)line[x]=(raw[offset++]+(prior[x]>>1))&255;
				for(let x=channels;x<stride;x++)line[x]=(raw[offset++]+((line[x-channels]+prior[x])>>1))&255;
			}else{
				for(let x=0;x<channels;x++)line[x]=(raw[offset++]+prior[x])&255;
				for(let x=channels;x<stride;x++){
					const a=line[x-channels],b=prior[x],c=prior[x-channels];
					const p=a+b-c;
					let pa=p-a;if(pa<0)pa=-pa;
					let pb=p-b;if(pb<0)pb=-pb;
					let pc=p-c;if(pc<0)pc=-pc;
					line[x]=(raw[offset++]+(pa<=pb&&pa<=pc?a:pb<=pc?b:c))&255;
				}
			}
			if(!interlace){
				const rowOut=y*width*4;
				if(type===6){
					data.set(line,rowOut);
				}else if(type===2){
					for(let p=0,q=rowOut;p<stride;p+=3,q+=4){data[q]=line[p];data[q+1]=line[p+1];data[q+2]=line[p+2];data[q+3]=255;}
				}else{
					for(let x=0,q=rowOut;x<pw;x++,q+=4){
						const index=line[x],i=index*3;if(i+2>=palette!.length)throw Error('Invalid PNG palette index');
						data[q]=palette![i];data[q+1]=palette![i+1];data[q+2]=palette![i+2];data[q+3]=alpha?.[index]??255;
					}
				}
			}else{
				const rowBase=(pass.y+y*pass.dy)*width;
				for(let x=0;x<pw;x++){
					const p=x*channels,q=(rowBase+pass.x+x*pass.dx)*4;
					if(type===3){const index=line[p],i=index*3;if(i+2>=palette!.length)throw Error('Invalid PNG palette index');data[q]=palette![i];data[q+1]=palette![i+1];data[q+2]=palette![i+2];data[q+3]=alpha?.[index]??255;}
					else{data[q]=line[p];data[q+1]=line[p+1];data[q+2]=line[p+2];data[q+3]=type===6?line[p+3]:255;}
				}
			}
			const swap=prior;prior=line;line=swap;
		}
	}
	return {width,height,data,hasAlpha:type===6||!!alpha};
}
function rgb(value:string):{color:RGB;alpha:number}|undefined{
	value=value.trim();
	const hex=/^#([\da-f]{6}|[\da-f]{3})$/i.exec(value);
	if(hex){const h=hex[1].length===3?hex[1].split('').map(c=>c+c).join(''):hex[1];return {color:[parseInt(h.slice(0,2),16),parseInt(h.slice(2,4),16),parseInt(h.slice(4,6),16)],alpha:1};}
	const srgb=/^color\(srgb\s+([^)]+)\)$/i.exec(value);
	if(srgb){
		const a=srgb[1].split(/[,\s/]+/).filter(Boolean).map(Number);
		if((a.length===3||a.length===4)&&a.every(v=>Number.isFinite(v))){
			const c=(v:number)=>Math.max(0,Math.min(255,Math.round(v*255)));
			return {color:[c(a[0]),c(a[1]),c(a[2])],alpha:a[3]??1};
		}
		return;
	}
	const m=/^rgba?\((.*)\)$/.exec(value);if(!m)return;
	const a=m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
	if((a.length!==3&&a.length!==4)||a.some(v=>!Number.isFinite(v))||a.slice(0,3).some(v=>v<0||v>255||!Number.isInteger(v)))return;
	return {color:[a[0],a[1],a[2]],alpha:a[3]??1};
}
function simple(style:CSSStyleDeclaration):boolean{
	return style.backgroundImage==='none'&&style.filter==='none'&&style.mixBlendMode==='normal'&&style.opacity==='1'&&style.transform==='none';
}
// A CSD menu's background has been replaced by a renderer-owned opaque
// center and translucent corners. Never infer a solid color at the edge.
export function popupSolidBackground(node:HTMLElement,region:{left:number;top:number;right:number;bottom:number},frame?:FrameDomCache):string|undefined{
 const color=node.getAttribute('data-vgtk-popup-solid');if(!color)return;
 const r=frame?frame.rect(node):node.getBoundingClientRect(),s=frame?frame.style(node):getComputedStyle(node);
 if(region.left<r.left||region.top<r.top||region.right>r.right||region.bottom>r.bottom)return;
 const corners=[s.borderTopLeftRadius,s.borderTopRightRadius,s.borderBottomRightRadius,s.borderBottomLeftRadius];
 for(let i=0;i<4;i++){
  const [x,y=x]=corners[i].split(' ').map(v=>v.endsWith('px')?parseFloat(v):NaN);
  if(!Number.isFinite(x)||!Number.isFinite(y))return;
  if((i===0||i===3?region.left<r.left+x:region.right>r.right-x)&&(i<2?region.top<r.top+y:region.bottom>r.bottom-y))return;
 }
 return color;
}
function solidBackdrop(element:HTMLElement,region:DOMRect,frame?:FrameDomCache):RGB|undefined{
	let color:RGB|undefined;
	for(let node:HTMLElement|null=element;node;node=node.parentElement){
		const style=frame?frame.style(node):getComputedStyle(node);
		// Even an opaque child participates in ancestor opacity/filter.
		if(style.opacity!=='1'||!identityClientFilter(node,style)||style.mixBlendMode!=='normal'||style.transform!=='none')return;
		if(color)continue;
		if(style.backgroundImage!=='none')return;
		const bg=node.hasAttribute('data-vgtk-popup-solid')?popupSolidBackground(node,region,frame):style.backgroundColor;
		const value=bg&&rgb(bg);
		if(!value)return;if(value.alpha===1)color=value.color;else if(value.alpha!==0)return;
	}
	return color;
}
interface Entry{symbolic?:boolean;kind:'image'|'mask'|'gtk-image'|'entry-icon'|'cell-pixbuf';url?:string;source?:Pixbuf;canvas?:HTMLCanvasElement;key?:string;loading?:boolean;failed?:boolean;maskStyle?:{maskImage:string;backgroundColor:string;position:string};entryPosition?:string;}
const entries=new WeakMap<HTMLElement,Entry>(),painters=new WeakMap<Document,PixbufPainter>();
function restore(node:HTMLElement,e:Entry):void{
	if(e.canvas){clientRasterPublisher?.clear(e.canvas);e.canvas.remove();}e.canvas=undefined;e.key=undefined;
	if(e.maskStyle){Object.assign(node.style,e.maskStyle);e.maskStyle=undefined;}
	if(e.entryPosition!==undefined){node.style.position=e.entryPosition;e.entryPosition=undefined;}
	node.removeAttribute('data-vgtk-entry-icon-painted');
	node.removeAttribute('data-vgtk-pixbuf-painted');
}
function safeSource(url:string,doc:Document):boolean{
	if(url.startsWith('data:image/png;'))return true;
	try{const parsed=new URL(url,doc.baseURI);return parsed.protocol==='blob:'?parsed.origin===doc.location.origin:parsed.origin===doc.location.origin&&['http:','https:'].includes(parsed.protocol);}catch{return false;}
}
class PixbufPainter{
	private pending=false;
	private readonly seen=new Set<HTMLElement>();
	private readonly resize=new ResizeObserver(()=>this.schedule());
	private readonly cache=new Map<string,Promise<Pixbuf>>();
	private readonly observer:MutationObserver;
	constructor(private readonly doc:Document){
		this.observer=new MutationObserver(records=>{if(painterMutationRelevant(records,doc,()=>this.seen.size>0))this.schedule();});
		this.observer.observe(doc.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['style','class','src','hidden','aria-selected','aria-disabled','data-icon-name']});
		const hasTargets=()=>this.seen.size>0||doc.querySelector('[data-vgtk-pixbuf]')!==null;
		const onTargeted=(event:Event)=>{if(painterEventRelevant(event,hasTargets))this.schedule();};
		for(const event of ['focusin','focusout','pointerover','pointerout','scroll'])doc.defaultView?.addEventListener(event,onTargeted,true);
		for(const event of ['resize','transitionend','vgtk:theme-changed'])doc.defaultView?.addEventListener(event,()=>this.schedule(),true);
		doc.addEventListener('vgtk:theme-changed',()=>this.schedule());
		doc.addEventListener('load',onTargeted,true);
	}
	schedule():void{if(this.pending)return;this.pending=true;this.doc.defaultView?.requestAnimationFrame(()=>{this.pending=false;this.paint();});}
	private fetch(url:string,allowProfile=false):Promise<Pixbuf>{
		const key=JSON.stringify([url,allowProfile]);
		let promise=this.cache.get(key);if(!promise){
			promise=(async()=>{const response=await fetch(url);if(!response.ok||!response.body)throw Error('Pixmap unavailable');const reader=response.body.getReader(),parts:Uint8Array<ArrayBuffer>[]=[];let length=0;
				try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>limit)throw Error('Pixmap too large');parts.push(new Uint8Array(value));}}
				finally{await reader.cancel().catch(()=>{});}
				const bytes=new Uint8Array(length);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.length;}return decodePixbufPng(bytes,{allowProfile});
			})();this.cache.set(key,promise);if(this.cache.size>128)this.cache.delete(this.cache.keys().next().value!);
		}return promise;
	}
	private paint():void{
		const connected=new Set(this.doc.querySelectorAll<HTMLElement>('[data-vgtk-pixbuf]'));
		for(const node of this.seen)if(!connected.has(node)){this.resize.unobserve(node);this.seen.delete(node);}
		const win=this.doc.defaultView;
		if(!connected.size||!win){this.observer.takeRecords();return;}
		const frame=createFrameDomCache(win);
		const actions:Array<()=>void>=[];
		for(const node of connected){
			const e=entries.get(node);if(!e)continue;
			if(!this.seen.has(node)){this.seen.add(node);this.resize.observe(node);}
			try{const op=this.paintNode(node,e,frame);if(op)actions.push(op);}catch{actions.push(()=>restore(node,e));}
		}
		for(const op of actions)op();
		this.observer.takeRecords();
	}
	private paintNode(node:HTMLElement,e:Entry,frame:FrameDomCache):(()=>void)|undefined{
		const style=frame.style(node),entry=e.kind==='entry-icon';
		const symbolic=e.kind==='mask'||entry&&!!style.getPropertyValue('--vgtk-symbolic-png').trim()&&style.getPropertyValue('--vgtk-symbolic-png').trim()!=='none';
		const source=entry&&!symbolic?/^url\(["']?(.*?)["']?\)$/.exec(style.getPropertyValue('--vgtk-entry-png').trim())?.[1]:symbolic?/^url\(["']?(.*?)["']?\)$/.exec(style.getPropertyValue('--vgtk-symbolic-png').trim())?.[1]:(node as HTMLImageElement).currentSrc;
		if(!source||!safeSource(source,this.doc))return ()=>restore(node,e);
		if(e.url!==source){restore(node,e);e.url=source;e.source=undefined;e.loading=false;e.failed=false;}
		if(!e.source&&!e.loading&&!e.failed){e.loading=true;void this.fetch(source,e.kind==='cell-pixbuf').then(p=>{if(e.url===source){e.source=p;e.loading=false;this.schedule();}},()=>{if(e.url===source){e.failed=true;e.loading=false;}});}
		const p=e.source,rect=frame.rect(node),scale=this.doc.defaultView?.devicePixelRatio??1;
		const bg=node.parentElement&&solidBackdrop(node.parentElement,rect,frame);
		const color=symbolic?rgb(style.color):undefined;
		if(entry)return this.paintEntryIcon(node,e,p,bg??undefined,rect,scale,style,symbolic);
		if(e.kind==='gtk-image'||e.kind==='cell-pixbuf')return this.paintGtkImage(node,e,p,bg??undefined,rect,scale,style,frame);
		// Only a one-to-one device-pixel allocation, with no scaling,
		// padding, border, transforms or complex backdrop, is supported.
		if(!p||!bg||!simple(style)||!node.getClientRects().length||style.visibility!=='visible'||p.width!==rect.width*scale||p.height!==rect.height*scale||!Number.isInteger(rect.x*scale)||!Number.isInteger(rect.y*scale)||
			['paddingTop','paddingBottom','paddingLeft','paddingRight','borderTopWidth','borderBottomWidth','borderLeftWidth','borderRightWidth'].some(k=>parseFloat(style[k as keyof CSSStyleDeclaration] as string)>0)||symbolic&&(!color||color.alpha!==1)||!symbolic&&(style.position!=='absolute'||!(node as HTMLImageElement).naturalWidth||rgb(style.backgroundColor)?.alpha!==0))return ()=>restore(node,e);
		const key=JSON.stringify([source,bg,color?.color,rect.width,rect.height,style.left,style.top]);
		if(e.key===key&&e.canvas?.isConnected)return;
		return ()=>{
			const canvas=e.canvas??this.doc.createElement('canvas');e.canvas=canvas;canvas.setAttribute('aria-hidden','true');
			canvas.width=p.width;canvas.height=p.height;
			Object.assign(canvas.style,{position:'absolute',display:'block',pointerEvents:'none',width:rect.width+'px',height:rect.height+'px',left:symbolic?'0px':style.left,top:symbolic?'0px':style.top,maxWidth:'none',maxHeight:'none'});
			const context=canvas.getContext('2d',{alpha:false});if(!context)throw Error('Pixmap canvas unavailable');
			const pixels=compositePixbuf(p,bg,color?.color);
			context.putImageData(new ImageData(pixels,p.width,p.height),0,0);
			if(symbolic){e.maskStyle??={position:node.style.position,maskImage:node.style.maskImage,backgroundColor:node.style.backgroundColor};if(style.position==='static')node.style.position='relative';node.style.maskImage='none';node.style.backgroundColor='transparent';node.append(canvas);}
			else node.after(canvas);
			clientRasterPublisher?.publish(canvas,pixels);node.setAttribute('data-vgtk-pixbuf-painted','opaque');e.key=key;
		};
	}
	// GtkEntry icons are CSS image/mask gadgets, not img elements.
	// Resolve the same guest PNG as the theme, then composite directly
	// on the opaque entry interior (rather than a browser alpha blend).
	private paintEntryIcon(node:HTMLElement,e:Entry,p:Pixbuf|undefined,bg:RGB|undefined,rect:DOMRect,scale:number,style:CSSStyleDeclaration,symbolic:boolean):(()=>void)|undefined{
		const fg=symbolic?rgb(style.color):undefined;
		if(!p||!bg||!node.getClientRects().length||style.visibility!=='visible'||style.opacity!=='1'||style.filter!=='none'||style.mixBlendMode!=='normal'||style.transform!=='none'||
			p.width!==rect.width*scale||p.height!==rect.height*scale||!Number.isInteger(rect.x*scale)||!Number.isInteger(rect.y*scale)||
			[style.paddingLeft,style.paddingRight,style.paddingTop,style.paddingBottom,style.borderLeftWidth,style.borderRightWidth,style.borderTopWidth,style.borderBottomWidth].some(v=>parseFloat(v)!==0)||symbolic&&(!fg||fg.alpha!==1)){
			return ()=>restore(node,e);
		}
		const key=JSON.stringify([e.url,symbolic,bg,fg?.color,rect.width,rect.height,scale]);
		if(e.key===key&&e.canvas?.isConnected)return;
		return ()=>{
			const canvas=e.canvas??this.doc.createElement('canvas');e.canvas=canvas;canvas.setAttribute('aria-hidden','true');
			canvas.width=p.width;canvas.height=p.height;
			Object.assign(canvas.style,{position:'absolute',display:'block',pointerEvents:'none',width:rect.width+'px',height:rect.height+'px',left:'0px',top:'0px',maxWidth:'none',maxHeight:'none',margin:'0',padding:'0',border:'0'});
			const context=canvas.getContext('2d',{alpha:false});if(!context)throw Error('Entry icon canvas unavailable');
			const pixels=compositePixbuf(p,bg,fg?.color);
			context.putImageData(new ImageData(pixels,p.width,p.height),0,0);
			e.entryPosition??=node.style.position;if(style.position==='static')node.style.position='relative';
			node.append(canvas);clientRasterPublisher?.publish(canvas,pixels);node.setAttribute('data-vgtk-entry-icon-painted','');e.key=key;
		};
	}

	// GtkImage retains its allocation and semantic image. For an actual
	// opaque solid backdrop paint the device-size pixbuf with GDK's integer
	// OVER instead of browser-specific alpha rounding. The sibling canvas
	// occupies only the intrinsic image rectangle, not the widget allocation.
	private paintGtkImage(node:HTMLElement,e:Entry,p:Pixbuf|undefined,bg:RGB|undefined,rect:DOMRect,scale:number,style:CSSStyleDeclaration,frame:FrameDomCache):(()=>void)|undefined{
		const cell=e.kind==='cell-pixbuf';
		const [x,y]=cell?[0,0]:style.objectPosition.split(' ').map(v=>/^[-.0-9]+px$/.test(v)?parseFloat(v):NaN);
		const w=p?p.width/scale:0,h=p?p.height/scale:0;
		const fg=e.symbolic?rgb(style.color):undefined;
		const palette=fg?{foreground:fg.color,alpha:Math.trunc(fg.alpha*255),
			success:rgb(style.getPropertyValue('--vgtk-color-success_color'))?.color??[77,153,5] as RGB,
			warning:rgb(style.getPropertyValue('--vgtk-color-warning_color'))?.color??[244,120,61] as RGB,
			error:rgb(style.getPropertyValue('--vgtk-color-error_color'))?.color??[203,0,0] as RGB}:undefined;
		const image=node as HTMLImageElement,px=(v:string)=>parseFloat(v)||0;
		const left=rect.left+px(style.borderLeftWidth)+px(style.paddingLeft)+x,top=rect.top+px(style.borderTopWidth)+px(style.paddingTop)+y;
		// GtkCellRendererPixbuf uses the allocated content rectangle, after
		// its renderer padding. Never substitute an unscaled surface for
		// a scaled or letterboxed browser image.
		const contentWidth=rect.width-px(style.borderLeftWidth)-px(style.borderRightWidth)-px(style.paddingLeft)-px(style.paddingRight);
		const contentHeight=rect.height-px(style.borderTopWidth)-px(style.borderBottomWidth)-px(style.paddingTop)-px(style.paddingBottom);
		if(cell&&(!p||!nativeCellPixbufSize(p,contentWidth,contentHeight,scale)||!['contain','fill','none'].includes(style.objectFit)))return ()=>restore(node,e);
		const integral=Number.isInteger(left*scale)&&Number.isInteger(top*scale);
		// gtk_icon_info_load_symbolic_for_context resolves the palette
		// before rendering, even if a fractional browser allocation prevents
		// an exact opaque OVER. Never display raw palette-weight RGB there.
		const backing=integral?bg:undefined;
		if(!p||(!backing&&!palette)||e.symbolic&&!palette||!simple(style)||!cell&&style.objectFit!=='none'&&!(e.symbolic&&style.objectFit==='contain')||style.visibility!=='visible'||!image.complete||!node.getClientRects().length||!Number.isFinite(x+y)||w>node.clientWidth||h>node.clientHeight||x<0||y<0||x+w>node.clientWidth||y+h>node.clientHeight)return ()=>restore(node,e);
		// The sibling canvas is position:absolute, so its containing block is
		// offsetParent rather than parentElement (which may be static, e.g. a
		// GtkToolButton's button moving when a window maximizes or resizes).
		const offsetParent=(e.canvas?.isConnected?e.canvas.offsetParent:node.offsetParent) as HTMLElement|null;
		const anchorRect=offsetParent?frame.rect(offsetParent):undefined;
		const relX=anchorRect?Math.round((left-anchorRect.left)*1000):Math.round(left*1000);
		const relY=anchorRect?Math.round((top-anchorRect.top)*1000):Math.round(top*1000);
		const key=JSON.stringify([e.url,backing,palette,relX,relY,rect.width,rect.height,scale,x,y]);
		const canvasRect=e.canvas?.isConnected&&e.canvas.parentElement===node.parentElement?frame.rect(e.canvas):undefined;
		const aligned=!!canvasRect&&Math.abs(canvasRect.left-left)<0.05&&Math.abs(canvasRect.top-top)<0.05;
		if(e.key===key&&aligned)return;
		return ()=>{
			const canvas=e.canvas??this.doc.createElement('canvas');e.canvas=canvas;canvas.setAttribute('aria-hidden','true');
			if(cell)canvas.dataset.vgtkCellPixbufOverlay='';
			canvas.width=p.width;canvas.height=p.height;
			Object.assign(canvas.style,{position:'absolute',display:'block',pointerEvents:'none',width:w+'px',height:h+'px',left:'0px',top:'0px',maxWidth:'none',maxHeight:'none',margin:'0',padding:'0',border:'0',zIndex:'0'});
			if(canvas.parentElement!==node.parentElement)node.after(canvas);
			const base=canvas.getBoundingClientRect();
			canvas.style.left=(left-base.left)+'px';canvas.style.top=(top-base.top)+'px';
			const colored=palette?colorSymbolicPixbuf(p,palette):p;
			const context=canvas.getContext('2d',{alpha:true});if(!context){restore(node,e);return;}
			const pixels=backing?compositePixbuf(colored,backing):new Uint8ClampedArray(colored.data);
			context.putImageData(new ImageData(pixels,p.width,p.height),0,0);
			clientRasterPublisher?.publish(canvas,pixels);
			node.setAttribute('data-vgtk-pixbuf-painted',backing?'opaque':'symbolic');e.key=key;
		};
	}

}
export function nativeCellPixbufSize(pixbuf:Pick<Pixbuf,'width'|'height'>,width:number,height:number,scale:number):boolean{
	return width>0&&height>0&&scale>0&&pixbuf.width===width*scale&&pixbuf.height===height*scale;
}
export function paintPixbuf(node:HTMLElement,kind:'image'|'mask'|'gtk-image'|'entry-icon'|'cell-pixbuf'='image',force=false):void{
	if(!force&&!canvasPaintEnabled(node.ownerDocument))return;
	if(entries.has(node))return;entries.set(node,{kind});node.setAttribute('data-vgtk-pixbuf','');
	let painter=painters.get(node.ownerDocument);if(!painter){painter=new PixbufPainter(node.ownerDocument);painters.set(node.ownerDocument,painter);}
	painter.schedule();
}
export function paintScaledGtkImage(node:HTMLImageElement,pixbuf:Pixbuf,symbolic=false):void{
	clearPixbuf(node);
	if(!symbolic&&!canvasPaintEnabled(node.ownerDocument))return;
	paintPixbuf(node,'gtk-image',symbolic);
	const entry=entries.get(node)!;entry.source=pixbuf;entry.url=node.currentSrc;entry.symbolic=symbolic;
}
export function clearPixbuf(node:HTMLElement):void{const e=entries.get(node);if(e)restore(node,e);entries.delete(node);node.removeAttribute('data-vgtk-pixbuf');}

// A GDK window's client is composited as one backing surface before the
// window manager's outer clip. CSS filter-effects establish a single
// isolated group, even for nested DOM paints and in Firefox. The identity
// filter changes no source color/alpha; the WM still owns the outer clip.
const groupedClients=new WeakSet<HTMLElement>();
export function registerIdentityClientFilter(root:HTMLElement):void{groupedClients.add(root);}
export function unregisterIdentityClientFilter(root:HTMLElement):void{groupedClients.delete(root);}
// Only the exact identity filter installed at a renderer-owned client
// boundary may be traversed by painters. Author filters remain unsupported.
export function identityClientFilter(node:HTMLElement,style:CSSStyleDeclaration):boolean{
 return style.filter==='none'||groupedClients.has(node)&&style.filter==='opacity(1)';
}
