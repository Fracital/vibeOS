import {identityClientFilter} from './pixbufPaint';
// GTK text is shaped by the guest Pango context and painted by Cairo.
// The DOM owns allocation, text semantics, hit testing and input. The
// canvas below is only the text surface, not a replacement widget tree.
import {getGuestPageText,type GuestPageText} from './guestText';
import {parseFontDescription} from './fontDescription';
import {pangoEllipsizedMinimum} from './fontMetrics';
import {parseGtkLinearImage,splitCssList} from './gtkLinearImage';
import {gtkButtonSolidRegion} from './gtkButtonDomPaint';
import {popupSolidBackground} from './pixbufPaint';
import {publishClientRaster,needsClientRaster} from './clientPaintProducer';
import type {PangoTextLayout,TextColor,TextFontOptions,TextLayoutOptions,TextLayoutMetrics,TextCursorPositions} from './textRasterizer';

export interface PangoPaintOptions extends TextLayoutOptions {
	/** Original Pango markup; semantic DOM text remains available to accessibility. */
	markupText?:string;
	description?:string;
	font?:Partial<TextFontOptions>;
	// GTK width-chars minimum when measuring without an explicit width.
	// This is not a CSS ch width and is not a cap on a later allocation.
	widthChars?:number;
	xalign?:number;
	yalign?:number;
	// For a single-line renderer, reserve its natural Pango width rather
	// than the browser's text width. Its existing CSS padding is retained.
	naturalWidth?:boolean;
	// GtkLabel requests the actual logical layout height, not inherited CSS line-height.
	naturalHeight?:boolean;
	// GtkLabel clip includes ink extending outside its logical allocation.
	inkOverhang?:boolean;
}
// One conversion of the GtkCellRendererText properties is shared by the
// Xfce icon-view allocator and its paint hook. No DOM width is inferred here.
export interface IconCellTextProperties {
	wrapWidth?:number;
	widthChars?:number;
	ellipsize?:string;
	wrapMode?:string;
	alignment?:string;
	xalign?:number;
	yalign?:number;
}
export function iconCellTextOptions(properties:IconCellTextProperties):PangoPaintOptions{
	const {wrapWidth,widthChars,ellipsize,wrapMode,alignment,xalign,yalign}=properties;
	const modes:Record<string,number>={none:0,start:1,middle:2,end:3};
	const wraps:Record<string,number>={word:0,char:1,'word-char':2};
	const alignments:Record<string,number>={left:0,center:1,right:2};
	return {
		width:wrapWidth!==undefined&&wrapWidth>=0?wrapWidth:undefined,
		widthChars,ellipsize:modes[ellipsize??'none']??0,
		wrap:wraps[wrapMode??'word-char']??2,
		singleParagraph:wrapWidth!==undefined&&wrapWidth<0,
		alignment:alignments[alignment??'left']??0,
		xalign:xalign??0.5,yalign:yalign??0.5,
	};
}
export interface PangoTextShadow {x:number;y:number;color:TextColor}
export interface PangoTextSurface {
	width:number;
	height:number;
	scale:number;
	x:number;
	y:number;
	color:TextColor;
	// Opaque backdrop may be supplied when the text region is known to
	// contain one solid color. Cairo then blends directly into that color.
	backdrop?:TextColor;
	shadows?:readonly PangoTextShadow[];
}
const clamp=(value:number)=>Math.max(0,Math.min(1,value));
const bytes=(color:TextColor)=>[Math.round(color.blue*color.alpha*255),Math.round(color.green*color.alpha*255),Math.round(color.red*color.alpha*255),Math.round(color.alpha*255)];
export function rasterizePangoText(layout:PangoTextLayout,surface:PangoTextSurface,raw?:(pixels:Uint8Array)=>void):ImageData{
	const {width,height,scale,x,y,color,backdrop,shadows}=surface;
	const w=Math.round(width*scale),h=Math.round(height*scale);
	if(w<=0||h<=0||!Number.isSafeInteger(w*h)||w*h>16777216)throw RangeError('Invalid Pango text surface');
	const pixels=new Uint8Array(w*h*4);
	if(backdrop){
		const bg=bytes(backdrop);
		for(let i=0;i<pixels.length;i+=4)pixels.set(bg,i);
	}
	const target={pixels,width:w,height:h,stride:w*4,scale};
	for(const shadow of [...(shadows??[])].reverse())layout.draw(target,x+shadow.x,y+shadow.y,shadow.color);
	layout.draw(target,x,y,color);
	raw?.(pixels);
	// Cairo ARGB32 on wasm32 is premultiplied BGRA. ImageData accepts
	// straight RGBA. For opaque surfaces no unpremultiplication occurs.
	const rgba=new Uint8ClampedArray(pixels.length);
	for(let i=0;i<pixels.length;i+=4){
		const alpha=pixels[i+3],factor=alpha===0?0:255/alpha;
		rgba[i]=Math.round(pixels[i+2]*factor);
		rgba[i+1]=Math.round(pixels[i+1]*factor);
		rgba[i+2]=Math.round(pixels[i]*factor);
		rgba[i+3]=alpha;
	}
	return new ImageData(rgba,w,h);
}
// gtk_label_size_allocate unions its gadget clip with the translated
// Pango ink rectangle. This changes paint bounds, never requisition.
export function pangoInkSurface(width:number,height:number,x:number,y:number,ink:TextLayoutMetrics['ink']){
	if(ink.width<=0||ink.height<=0)return {left:0,top:0,width,height};
	const left=Math.min(0,x+ink.x),top=Math.min(0,y+ink.y);
	return {left,top,width:Math.max(width,x+ink.x+ink.width)-left,height:Math.max(height,y+ink.y+ink.height)-top};
}
export function cssColor(value:string):TextColor|undefined{
	// color-mix(in srgb, currentColor ..., transparent) is serialized as
	// color(srgb ...) by the browser rather than legacy rgba().
	const srgb=/^color\(srgb\s+(.*)\)$/.exec(value);
	const match=srgb??/^rgba?\((.*)\)$/.exec(value);
	if(!match)return;
	const channels=match[1].split(/[,\s/]+/).filter(Boolean);
	if(channels.length!==3&&channels.length!==4)return;
	const rgb=channels.slice(0,3).map(v=>v.endsWith('%')?parseFloat(v)/100:Number(v)/(srgb?1:255));
	const alpha=channels[3]===undefined?1:channels[3].endsWith('%')?parseFloat(channels[3])/100:Number(channels[3]);
	if(![...rgb,alpha].every(Number.isFinite))return;
	return {red:clamp(rgb[0]),green:clamp(rgb[1]),blue:clamp(rgb[2]),alpha:clamp(alpha)};
}
// GTK's no-blur shadow path paints the same layout at the CSS offset.
export function parsePangoTextShadows(value:string):PangoTextShadow[]|undefined{
 if(value==='none')return [];
 const parts=splitCssList(value);if(!parts.length)return;
 const shadows:PangoTextShadow[]=[];
 for(const part of parts){
  const c=/rgba?\([^)]*\)/.exec(part)?.[0],color=c&&cssColor(c);
  if(!color)return;
  const offsets=part.replace(c!,'').trim().split(/\s+/);
  if(offsets.length<2||offsets.length>3||offsets.some(v=>!/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)px$/.test(v)))return;
  const [x,y,blur=0]=offsets.map(parseFloat);
  if(!Number.isFinite(x+y)||blur!==0)return;
  if(color.alpha>0)shadows.push({x,y,color});
 }
 return shadows;
}
type PaintRegion={left:number;top:number;right:number;bottom:number};
// GTK themes express some solid gadget fills as a two-stop linear image.
// A constant opaque image is equivalent to a solid surface only away from
// its clipped edges. Reject other images, shadows and ambiguous CSS boxes.
export function constantLinearBackdrop(image:string):TextColor|undefined{
 const gradient=parseGtkLinearImage(image);
 if(!gradient||gradient.repeating)return;
 const [first,...rest]=gradient.stops;
 const [red,green,blue,alpha]=first.color;
 if(alpha!==1||!rest.every(s=>s.color.every((v,i)=>v===first.color[i])))return;
 return {red,green,blue,alpha};
}
function imageInterior(style:CSSStyleDeclaration,rect:DOMRect,region:PaintRegion,inset=0):boolean{
 if(style.boxShadow!=='none'&&!inset||!['border-box','padding-box'].includes(style.backgroundClip)||
 !['border-box','padding-box'].includes(style.backgroundOrigin)||!['auto','auto auto'].includes(style.backgroundSize)||
 !['0% 0%','0px 0px'].includes(style.backgroundPosition))return false;
 const px=(s:string)=>/^\d+(?:\.\d+)?px$/.test(s)?parseFloat(s):NaN;
 const [t,r,b,l]=[style.borderTopWidth,style.borderRightWidth,style.borderBottomWidth,style.borderLeftWidth].map(px);
 if(![t,r,b,l].every(Number.isFinite))return false;
 const inner={left:rect.left+l+inset,top:rect.top+t+inset,right:rect.right-r-inset,bottom:rect.bottom-b-inset};
 if(region.left<inner.left||region.top<inner.top||region.right>inner.right||region.bottom>inner.bottom)return false;
 const corners=[style.borderTopLeftRadius,style.borderTopRightRadius,style.borderBottomRightRadius,style.borderBottomLeftRadius];
 for(let i=0;i<4;i++){
  const [x,y=x]=corners[i].split(' ').map(px);
  if(!Number.isFinite(x)||!Number.isFinite(y))return false;
  const left=i===0||i===3,top=i<2;
  // Excluding the entire corner bounding box is conservative even when
  // GTK shrinks radii to fit the allocation.
  if((left?region.left<rect.left+x:region.right>rect.right-x)&&
     (top?region.top<rect.top+y:region.bottom>rect.bottom-y))return false;
 }
 return true;
}
function solidBackdrop(node:HTMLElement,region:PaintRegion,expanded:boolean):TextColor|undefined{
	for(let current:HTMLElement|null=node;current;current=current.parentElement){
		const style=getComputedStyle(current);
		if(style.mixBlendMode!=='normal'||!identityClientFilter(current,style))return;
  if(style.backgroundImage!=='none'){
   const color=constantLinearBackdrop(style.backgroundImage);
   return color&&style.opacity==='1'&&(imageInterior(style,current.getBoundingClientRect(),region)||
    gtkButtonSolidRegion(current,region,[color.red,color.green,color.blue,color.alpha]))?color:undefined;
  }
		if(current.hasAttribute('data-vgtk-popup-solid')){
   const bg=popupSolidBackground(current,region);return bg?cssColor(bg):undefined;
  }
		const color=cssColor(style.backgroundColor);
		if(!color||color.alpha===0)continue;
		if(color.alpha!==1)return;
		if(expanded){
			const rect=current.getBoundingClientRect();
			if(region.left<rect.left||region.top<rect.top||region.right>rect.right||region.bottom>rect.bottom)return;
		}
		return color;
	}
}
function fontOptions(service:GuestPageText,node:HTMLElement,style:CSSStyleDeclaration,override?:string,explicitFamily=false):Partial<TextFontOptions>{
	const defaults=service.fontOptions(node);
	if(override)return {description:override,direction:style.direction==='rtl'?1:0};
	const base=parseFontDescription(defaults.description);
	const size=parseFloat(style.fontSize),expected=base.absolute?base.size:base.size*defaults.dpi/72;
	const weight=Number(style.fontWeight);
	const direction=style.direction==='rtl'?1:0;
	// Preserve the guest font description at its real point size (CSS
	// computed sizes may be truncated by the browser).
	if(!explicitFamily&&Math.abs(size-expected)<0.02&&weight===base.weight&&style.fontStyle===base.style)return {direction};
	const family=style.fontFamily.split(',').map(value=>value.trim().replace(/^["']|["']$/g,'')).join(', ');
	const weights:Record<number,string>={100:'Thin',200:'Ultra-Light',300:'Light',350:'Semi-Light',380:'Book',400:'',500:'Medium',600:'Semi-Bold',700:'Bold',800:'Ultra-Bold',900:'Heavy',1000:'Ultra-Heavy'};
	const fontStyle=style.fontStyle==='italic'?'Italic':style.fontStyle.startsWith('oblique')?'Oblique':'';
	const fontSize=explicitFamily&&Math.abs(size-expected)<0.02&&!base.absolute?String(base.size):size+'px';
	return {description:family+', '+[weights[weight]??'weight='+weight,fontStyle,fontSize].filter(Boolean).join(' '),direction};
}
// The layout consumer and painter resolve exactly the same guest font
// options and Pango layout width. Padding is owned by the cell allocator.
function resolvedFont(service:GuestPageText,options:PangoPaintOptions,node?:HTMLElement):Partial<TextFontOptions>{
	return {...(node?fontOptions(service,node,getComputedStyle(node),options.description):options.description?{description:options.description}:{}),...options.font};
}
// GTK entry requisition consumes the same guest font metrics as text painting.
export function measurePangoFontWidths(node:HTMLElement){
	const service=getGuestPageText();if(!service)return;
	const layout=service.createLayout(resolvedFont(service,{},node),node);
	try{return layout.fontMetrics();}finally{layout.dispose();}
}
// Empty GtkEntry cursor uses the guest Pango single-line logical extent.
export function measurePangoEntryHeight(node:HTMLElement):number|undefined{
 const service=getGuestPageText();if(!service)return;
 const layout=service.createLayout(resolvedFont(service,{},node),node);
 try{return layout.measure('',{singleParagraph:true,width:-1}).logical.height;}finally{layout.dispose();}
}
// gtkentry.c:get_layout_position. The line logical y is relative to
// its baseline; all arithmetic before the final division is in Pango units.
export function entryLayoutY(height:number,ascent:number,descent:number,lineY:number,lineHeight:number):number{
 const area=height*1024;
 let y=Math.trunc((area-ascent-descent)/2)+ascent+lineY;
 if(lineHeight>area)y=Math.trunc((area-lineHeight)/2);
 else if(y<0)y=0;
 else if(y+lineHeight>area)y=area-lineHeight;
 return Math.trunc(y/1024);
}

// gtk_entry_draw_text: the noninteractive, fully visible LTR layout can
// be painted into the input's actual content allocation. Keep the input
// itself for editing, accessibility, selection, scrolling and IME. Those
// paths remain browser-rendered until their GTK state is ported.
const entryTextStyles=new WeakSet<Document>();
export class UnfocusedEntryTextPaint {
 private readonly abort=new AbortController();
 private readonly resize:ResizeObserver;
 private readonly mutations:MutationObserver;
 private canvas?:HTMLCanvasElement;
 private key?:string;
 private pending=0;
 constructor(private readonly root:HTMLElement,private readonly input:HTMLInputElement){
  const doc=root.ownerDocument,signal=this.abort.signal;
  if(!entryTextStyles.has(doc)){
   entryTextStyles.add(doc);const style=doc.createElement('style');
   style.textContent='input[data-vgtk-entry-text-painted]:not(:focus){-webkit-text-fill-color:transparent!important}';doc.head.append(style);
  }
  this.resize=new ResizeObserver(()=>this.refresh());this.resize.observe(root);this.resize.observe(input);
  this.mutations=new MutationObserver(()=>this.refresh());
  this.mutations.observe(root,{attributes:true,attributeFilter:['class','style','hidden','aria-disabled','data-vgtk-inactive','data-vgtk-entry-painted']});
  this.mutations.observe(input,{attributes:true,attributeFilter:['class','style','disabled','type','dir','readonly']});
  for(const name of ['focus','pointerdown','compositionstart'])input.addEventListener(name,()=>this.clear(),{signal});
  for(const name of ['blur','input','select','scroll','compositionend'])input.addEventListener(name,()=>this.refresh(),{signal});
  for(const event of ['vgtk:theme-changed','focusin','focusout'])doc.addEventListener(event,()=>this.refresh(),{signal});
  doc.defaultView?.addEventListener('resize',()=>this.refresh(),{signal});
  this.refresh();
 }
 refresh():void{
  if(this.pending||this.abort.signal.aborted)return;
  this.pending=this.root.ownerDocument.defaultView?.requestAnimationFrame(()=>{this.pending=0;try{this.paint();}catch{this.clear();}})??0;
 }
 private clear():void{
  this.input.removeAttribute('data-vgtk-entry-text-painted');this.canvas?.remove();this.canvas=undefined;this.key=undefined;
 }
 private paint():void{
  const {root,input}=this,doc=root.ownerDocument,service=getGuestPageText();
  if(!service||!input.isConnected||!input.getClientRects().length||doc.activeElement===input||input.type!=='text'||!input.value||input.disabled||input.selectionStart!==input.selectionEnd||input.scrollLeft!==0){this.clear();return;}
  const s=getComputedStyle(input),rs=getComputedStyle(root),r=input.getBoundingClientRect(),rr=root.getBoundingClientRect(),scale=doc.defaultView?.devicePixelRatio??1;
  const width=r.width,height=r.height,x=r.left-rr.left-parseFloat(rs.borderLeftWidth),y=r.top-rr.top-parseFloat(rs.borderTopWidth);
  const color=cssColor(s.color),background=cssColor(rs.backgroundColor);
  const box={left:r.left,top:r.top,right:r.right,bottom:r.bottom};
  const simple=(v:CSSStyleDeclaration)=>v.opacity==='1'&&v.transform==='none'&&v.filter==='none'&&v.mixBlendMode==='normal'&&v.backgroundImage==='none';
  // Admit the zero-offset, zero-blur inset ring painted by the entry
  // border renderer only when the complete text surface misses the ring.
  const ring=/^rgba?\([^)]*\) 0px 0px 0px (\d+(?:\.\d+)?)px inset$/.exec(rs.boxShadow);
  const inset=ring&&root.hasAttribute('data-vgtk-entry-painted')?Number(ring[1]):0;
  if(!color||!background||background.alpha!==1||cssColor(s.backgroundColor)?.alpha!==0||s.boxShadow!=='none'||s.outlineStyle!=='none'||input.parentElement!==root||!simple(s)||!simple(rs)||s.direction!=='ltr'||!['start','left'].includes(s.textAlign)||parseFloat(s.textIndent)!==0||s.textShadow!=='none'||s.visibility!=='visible'||rs.position==='static'||!imageInterior(rs,rr,box,inset)||![width,height,x,y,r.left*scale,r.top*scale,width*scale,height*scale].every(Number.isInteger)||width<=0||height<=0||[s.paddingTop,s.paddingRight,s.paddingBottom,s.paddingLeft,s.borderTopWidth,s.borderRightWidth,s.borderBottomWidth,s.borderLeftWidth].some(v=>parseFloat(v)!==0)){
   this.clear();return;
  }
  const font=resolvedFont(service,{},input),key=JSON.stringify([input.value,service.fontOptions(input),font,width,height,x,y,scale,color,background]);
  if(this.key===key&&this.canvas?.parentElement===root)return;
  const layout=service.createLayout(font,input);
  try{
   const metrics=layout.measureUnits(input.value,{singleParagraph:true,width:-1});
   // Do not replace a scrolled/clipped entry with a different hit target.
   if(metrics.logical.width>width*1024||metrics.missingGlyphs){this.clear();return;}
   const {ascent,descent}=layout.contextMetrics();
   const top=entryLayoutY(height,ascent,descent,metrics.logical.y-metrics.baseline,metrics.logical.height);
   const image=rasterizePangoText(layout,{width,height,scale,x:0,y:top,color,backdrop:background});
   const canvas=this.canvas??doc.createElement('canvas');canvas.setAttribute('aria-hidden','true');canvas.dataset.vgtkEntryTextRaster='';
   Object.assign(canvas.style,{position:'absolute',pointerEvents:'none',display:'block',margin:'0',padding:'0',border:'0',maxWidth:'none',maxHeight:'none',left:x+'px',top:y+'px',width:width+'px',height:height+'px',zIndex:'1'});
   canvas.width=image.width;canvas.height=image.height;canvas.getContext('2d',{alpha:true})!.putImageData(image,0,0);
   if(canvas.parentElement!==root)root.append(canvas);this.canvas=canvas;this.key=key;input.setAttribute('data-vgtk-entry-text-painted','');
  }finally{layout.dispose();}
 }
 dispose():void{this.abort.abort();this.resize.disconnect();this.mutations.disconnect();if(this.pending)this.root.ownerDocument.defaultView?.cancelAnimationFrame(this.pending);this.pending=0;this.clear();}
}
// TextView uses the actual text CSS node, not the outer widget's Sans
// default. Its monospace family may differ even at the same point size.
export function measurePangoTextCursor(node:HTMLElement,text:string,byteIndex:number,options:TextLayoutOptions):{cursor:TextCursorPositions;metrics:TextLayoutMetrics}|undefined{
	const service=getGuestPageText();if(!service)return;
	const layout=service.createLayout(fontOptions(service,node,getComputedStyle(node),undefined,true),node);
	try{
		const metrics=layout.measure(text,options),cursor=layout.cursorPosition(byteIndex);
		return cursor?{cursor,metrics}:undefined;
	}finally{layout.dispose();}
}
function layoutOptions(options:PangoPaintOptions):TextLayoutOptions{
	const {description:_,font:__,widthChars:___,xalign:____,yalign:_____,naturalWidth:______,naturalHeight:________,markupText:_______,inkOverhang:_________,...layout}=options;
	return layout;
}
function measureLayout(layout:PangoTextLayout,text:string,options:PangoPaintOptions,allocation?:number):TextLayoutMetrics{
	const measure=layoutOptions(options);
	const natural=layout.measure(text,{...measure,width:-1});
	let width=measure.width;
	if(allocation!==undefined){
		// GTK renders ellipsized text into the allocated cell, not into
		// its width-chars requisition. Wrapping can also use a narrower
		// allocation than its requested width.
		if(measure.ellipsize||measure.width!==undefined&&measure.width>=0||!measure.singleParagraph)
			width=Math.min(allocation,width!==undefined&&width>=0?width:allocation);
		else width=-1;
	}else if(width===undefined&&(options.ellipsize||(options.widthChars??-1)>0)){
		width=options.ellipsize?pangoEllipsizedMinimum(natural.logical.width,layout.fontMetrics(),options.widthChars):
			Math.min(natural.logical.width,Math.floor((layout.fontMetrics().approximateCharWidth+512)/1024)*options.widthChars!);
	}
	if(width===undefined||width<0)return natural;
	// gtk_cell_renderer_text_get_layout limits wrap width to text width.
	// Avoid artificial trailing space on short wrapped or ellipsized text.
	return layout.measure(text,{...measure,width:Math.min(width,natural.logical.width)});
}
// Measure without a browser glyph-width fallback. A node is optional;
// when present, its computed font and direction are resolved as for paint.
export function measurePangoText(text:string,options:PangoPaintOptions={},node?:HTMLElement):TextLayoutMetrics|undefined{
	const service=getGuestPageText();
	if(!service)return;
	const layout=service.createLayout(resolvedFont(service,options,node),node);
	try{return measureLayout(layout,text,options);}
	finally{layout.dispose();}
}
interface Registration{
	options:PangoPaintOptions;
	canvas?:HTMLCanvasElement;
	key?:string;
	sourceWidth?:string;
	sourcePosition?:string;
	sourceHeight?:string;
	sourceTextFill?:string;
	sourceUserSelect?:string;
}
const entries=new WeakMap<HTMLElement,Registration>();
const painters=new WeakMap<Document,TextPainter>();
class TextPainter{
	private pending=false;
	private readonly seen=new Set<HTMLElement>();
	private readonly resize:ResizeObserver;
	constructor(private readonly doc:Document){
		this.resize=new ResizeObserver(()=>this.schedule());
		const shadowStyle=doc.createElement('style');
		shadowStyle.textContent='[data-vgtk-pango-shadow]{text-shadow:none!important}';
		doc.head.append(shadowStyle);
		const observer=new MutationObserver(()=>this.schedule());
		observer.observe(doc.documentElement,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['class','style','hidden','aria-disabled','aria-selected','data-vgtk-inactive']});
		for(const event of ['focusin','focusout','pointerover','pointerout','resize'])doc.defaultView?.addEventListener(event,()=>this.schedule(),true);
  doc.addEventListener('vgtk:button-raster',()=>this.schedule());
	}
	schedule():void{
		if(this.pending)return;
		this.pending=true;
		this.doc.defaultView?.requestAnimationFrame(()=>{this.pending=false;this.paint();});
	}
	private paint():void{
		const service=getGuestPageText();
		const connected=new Set(this.doc.querySelectorAll<HTMLElement>('[data-vgtk-pango-text]'));
		for(const node of this.seen)if(!connected.has(node)){this.resize.unobserve(node);this.seen.delete(node);}
		if(!service)return;
		const layouts=new Map<string,PangoTextLayout>();
		try{
			for(const node of connected){
				const entry=entries.get(node);
				// Measurement clones carry attributes but not registrations.
				if(!entry)continue;
				if(!this.seen.has(node)){this.seen.add(node);this.resize.observe(node);}
				try{this.paintNode(service,layouts,node,entry);}
				catch(error){
					// Keep the semantic text usable if the font or surface
					// cannot be painted. A fallback is not exact parity.
					restore(node,entry);
					if(node.dataset.vgtkPangoPaint!=='fallback')node.dataset.vgtkPangoPaint='fallback';
					console.warn('GTK text rasterization failed',error);
				}
			}
		}finally{for(const layout of layouts.values())layout.dispose();}
	}
	private paintNode(service:GuestPageText,layouts:Map<string,PangoTextLayout>,node:HTMLElement,entry:Registration):void{
		if(!node.getClientRects().length)return;
		const value=entry.options.markupText??node.textContent??'';
		if(!value){restore(node,entry);return;}
		const hadShadow=node.hasAttribute('data-vgtk-pango-shadow');
		if(hadShadow)node.removeAttribute('data-vgtk-pango-shadow');
		const style=getComputedStyle(node),shadowValue=style.textShadow;
		if(hadShadow)node.setAttribute('data-vgtk-pango-shadow','');
		const color=cssColor(style.color);
		// Registration is for non-selectable text only. The browser may
		// inherit user-select:text from the desktop window content; that
		// is not GtkLabel:selectable or a selectable GtkCellRendererText.
		// Interactive markup and rotated text remain native DOM.
		const options=resolvedFont(service,entry.options,node);
		const fontKey=JSON.stringify([service.fontOptions(node),options]);
		let layout=layouts.get(fontKey);
		if(!layout){layout=service.createLayout(options,node);layouts.set(fontKey,layout);}
		const {xalign=0,yalign=0.5}=entry.options;
		const px=(name:string)=>parseFloat(style.getPropertyValue(name))||0;
		const horizontal=px('padding-left')+px('padding-right');
		const vertical=px('padding-top')+px('padding-bottom');
		applyNaturalSize(node,entry,layout,value);
		const shadows=shadowValue==='none'?[]:!entry.options.markup?parsePangoTextShadows(shadowValue):undefined;
		if(!color||!shadows||style.transform!=='none'){
			restore(node,entry,true);if(node.dataset.vgtkPangoPaint!=='fallback')node.dataset.vgtkPangoPaint='fallback';return;
		}
		// Use the actual allocation. GtkLabel and GtkCellRendererText
		// both pass a constrained width to Pango when ellipsizing.
		const width=Math.max(0,Math.floor(node.clientWidth-horizontal));
		const height=Math.max(0,Math.floor(node.clientHeight-vertical));
		if(!width||!height)return;
		const metrics=measureLayout(layout,value,entry.options,width);
		const scale=this.doc.defaultView?.devicePixelRatio??1;
		const x=Math.floor(Math.max(0,width-metrics.logical.width)*clamp(options.direction===1?1-xalign:xalign))-metrics.logical.x;
		const y=Math.floor(Math.max(0,height-metrics.logical.height)*clamp(yalign))-metrics.logical.y;
		let bounds=entry.options.inkOverhang&&style.overflowX==='visible'&&style.overflowY==='visible'
			?pangoInkSurface(width,height,x,y,metrics.ink):{left:0,top:0,width,height};
		if(shadows.length&&metrics.ink.width>0&&metrics.ink.height>0&&style.overflowX==='visible'&&style.overflowY==='visible'){
   const ink=metrics.ink,l=Math.min(bounds.left,...shadows.map(s=>Math.floor(x+ink.x+s.x))),t=Math.min(bounds.top,...shadows.map(s=>Math.floor(y+ink.y+s.y)));
   const r=Math.max(bounds.left+bounds.width,...shadows.map(s=>Math.ceil(x+ink.x+ink.width+s.x))),b=Math.max(bounds.top+bounds.height,...shadows.map(s=>Math.ceil(y+ink.y+ink.height+s.y)));
   bounds={left:l,top:t,width:r-l,height:b-t};
  }
		const expanded=bounds.left!==0||bounds.top!==0||bounds.width!==width||bounds.height!==height;
		const left=px('padding-left')+bounds.left,top=px('padding-top')+bounds.top;
		const rect=node.getBoundingClientRect();
		const screenLeft=rect.left+px('border-left-width')+left,screenTop=rect.top+px('border-top-width')+top;
		// Keep opaque Cairo composition only if the expanded ink lies
		// entirely within the solid backdrop's rectangle.
			const background=solidBackdrop(node,{left:screenLeft,top:screenTop,right:screenLeft+bounds.width,bottom:screenTop+bounds.height},expanded);
		const key=JSON.stringify([value,fontKey,entry.options,width,height,scale,color,background,shadowValue,shadows,xalign,yalign,bounds,left,top]);
		if(entry.key===key&&entry.canvas?.parentElement===node)return;
		let raw:Uint8Array|undefined;
		const image=rasterizePangoText(layout,{width:bounds.width,height:bounds.height,scale,x:x-bounds.left,y:y-bounds.top,color,backdrop:background,shadows},needsClientRaster(node)?pixels=>{raw=pixels;}:undefined);
		let canvas=entry.canvas;
		if(!canvas){
			canvas=this.doc.createElement('canvas');
			canvas.setAttribute('aria-hidden','true');
			canvas.style.cssText='position:absolute;pointer-events:none;display:block;max-width:none;max-height:none;';
			entry.canvas=canvas;
		}
		if(canvas.parentElement!==node)node.append(canvas);
		canvas.width=image.width;canvas.height=image.height;
		Object.assign(canvas.style,{width:bounds.width+'px',height:bounds.height+'px',left:left+'px',top:top+'px'});
		const context=canvas.getContext('2d',{alpha:true});
		if(!context)throw Error('Cairo text surface canvas unavailable');
		context.putImageData(image,0,0);
		if(raw)publishClientRaster(canvas,image.width,image.height,raw);
		if(style.position==='static')node.style.position='relative';
		node.style.setProperty('-webkit-text-fill-color','transparent');
		node.style.userSelect='none';
		node.toggleAttribute('data-vgtk-pango-shadow',shadowValue!=='none');
		node.dataset.vgtkPangoPaint=background?'cairo-solid':'cairo-transparent';
		entry.key=key;
	}
}
function applyNaturalSize(node:HTMLElement,entry:Registration,layout:PangoTextLayout,value:string):void{
	const {naturalWidth,naturalHeight}=entry.options;
	if(!naturalWidth&&!naturalHeight)return;
	const logical=measureLayout(layout,value,{...entry.options,width:-1}).logical;
	if(naturalWidth&&node.style.width!==logical.width+'px')node.style.width=logical.width+'px';
	if(naturalHeight&&node.style.height!==logical.height+'px')node.style.height=logical.height+'px';
}
// Refresh live registered text before cloning an intrinsic requisition.
// A styled button can need Pango metrics even when its text-shadow
// requires a browser paint fallback. Never measure an unregistered clone.
export function refreshPangoNaturalSize(root:HTMLElement):void{
	const service=getGuestPageText();if(!service||!root.isConnected)return;
	for(const node of [root,...root.querySelectorAll<HTMLElement>('[data-vgtk-pango-text]')]){
		const entry=entries.get(node);if(!entry||(!entry.options.naturalWidth&&!entry.options.naturalHeight))continue;
		const value=entry.options.markupText??node.textContent??'';if(!value)continue;
		try{
			const layout=service.createLayout(resolvedFont(service,entry.options,node),node);
			try{applyNaturalSize(node,entry,layout,value);}finally{layout.dispose();}
		}catch{/* Keep semantic DOM requisition if guest metrics are unavailable. */}
	}
}
function restore(node:HTMLElement,entry:Registration,preserveRequisition=false):void{
	entry.canvas?.remove();entry.canvas=undefined;entry.key=undefined;node.removeAttribute('data-vgtk-pango-shadow');
	if(!preserveRequisition&&entry.sourceWidth!==undefined&&node.style.width!==entry.sourceWidth)node.style.width=entry.sourceWidth;
	if(entry.sourcePosition!==undefined&&node.style.position!==entry.sourcePosition)node.style.position=entry.sourcePosition;
	if(!preserveRequisition&&entry.sourceHeight!==undefined&&node.style.height!==entry.sourceHeight)node.style.height=entry.sourceHeight;
	if(entry.sourceUserSelect!==undefined&&node.style.userSelect!==entry.sourceUserSelect)node.style.userSelect=entry.sourceUserSelect;
	if(node.style.getPropertyValue('-webkit-text-fill-color')!==(entry.sourceTextFill??'')){
		if(entry.sourceTextFill)node.style.setProperty('-webkit-text-fill-color',entry.sourceTextFill);
		else node.style.removeProperty('-webkit-text-fill-color');
	}
}
// Register a non-selectable plain text node without changing its DOM text or accessibility.
// Call after updating text and CSS properties; a shared document observer
// repaints changed allocations, selection, backdrop and theme state.
export function paintPangoText(node:HTMLElement,options:PangoPaintOptions={}):void{
	const prior=entries.get(node);
	if(prior){restore(node,prior);entries.delete(node);}
	if(!getGuestPageText())return;
	const entry:Registration={options:{...options},sourceWidth:node.style.width,sourcePosition:node.style.position,sourceHeight:node.style.height,sourceUserSelect:node.style.userSelect,sourceTextFill:node.style.getPropertyValue('-webkit-text-fill-color')};
	entries.set(node,entry);
	node.dataset.vgtkPangoText='';
	let painter=painters.get(node.ownerDocument);
	if(!painter){painter=new TextPainter(node.ownerDocument);painters.set(node.ownerDocument,painter);}
	painter.schedule();
}
export function clearPangoText(node:HTMLElement):void{
	const entry=entries.get(node);
	if(entry)restore(node,entry);
	entries.delete(node);
	delete node.dataset.vgtkPangoText;
	delete node.dataset.vgtkPangoPaint;
}
