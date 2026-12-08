import {groupNativeClientSurface} from './clientSurfaceGroup';
import {identityClientFilter} from './pixbufPaint';
// A conservative complete-client producer. The renderer contract lives in
// clientPaintGroup.ts on the renderer branch; these inferred structural
// records match CompleteClientPaintSnapshot without a second renderer.
import {cssRoundedColor} from './roundedLabelPaint';
import {activeClientRoots,getClientRaster,publishClientRgba,clearClientRaster} from './clientPaintRaster';
import {setPixbufRasterPublisher} from './pixbufPaint';
export {needsClientRaster,publishClientRaster,clearClientRaster} from './clientPaintRaster';
type Rect={x:number;y:number;width:number;height:number};
type Solid={kind:'solid';rect:Rect;rgba:readonly [number,number,number,number];clip?:Rect};
type Raster={kind:'raster';rect:Rect;pixels:Uint8Array;stride:number;clip?:Rect};
type Layer=Solid|Raster;
const intersect=(a:Rect,b:Rect):Rect=>{
 const x=Math.max(a.x,b.x),y=Math.max(a.y,b.y);
 return {x,y,width:Math.max(0,Math.min(a.x+a.width,b.x+b.width)-x),height:Math.max(0,Math.min(a.y+a.height,b.y+b.height)-y)};
};
const nonzero=(s:string)=>parseFloat(s)!==0;
function unsupported(node:HTMLElement,s:CSSStyleDeclaration):boolean{
 return s.opacity!=='1'||s.transform!=='none'||!identityClientFilter(node,s)||s.mixBlendMode!=='normal'||
 s.backgroundImage!=='none'||s.boxShadow!=='none'||s.textShadow!=='none'||s.clipPath!=='none'||
 s.getPropertyValue('mask-image')!=='none'&&!!s.getPropertyValue('mask-image')||
 s.getPropertyValue('backdrop-filter')!=='none'&&!!s.getPropertyValue('backdrop-filter')||
 s.outlineStyle!=='none'&&nonzero(s.outlineWidth)||
 [s.borderTopWidth,s.borderRightWidth,s.borderBottomWidth,s.borderLeftWidth].some(nonzero)||
 [s.borderTopLeftRadius,s.borderTopRightRadius,s.borderBottomLeftRadius,s.borderBottomRightRadius].some(v=>v.split(' ').some(nonzero))||
 s.zIndex!=='auto'||s.order!=='0'||s.isolation==='isolate'||s.position==='sticky'||s.position==='fixed'||
 s.textDecorationLine!=='none'||s.getPropertyValue('content-visibility')==='auto';
}
/** Return no snapshot for an unsupported paint, including an unregistered
 * canvas, a native form control, browser glyphs, fractional device edges,
 * nonrectangular clips, or unresolved CSS. No browser screenshot fallback. */
export function snapshotClientPaint(root:HTMLElement){
 if(!root.isConnected||!root.getClientRects().length)return;
 const scale=root.ownerDocument.defaultView?.devicePixelRatio??1,base=root.getBoundingClientRect();
 const width=base.width*scale,height=base.height*scale;
 if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<=0||height<=0||width*height>16777216)return;
 const bounds={x:0,y:0,width,height},layers:Layer[]=[];
 const rect=(node:HTMLElement):Rect|undefined=>{
  const r=node.getBoundingClientRect(),v={x:(r.left-base.left)*scale,y:(r.top-base.top)*scale,width:r.width*scale,height:r.height*scale};
  return Object.values(v).every(Number.isSafeInteger)?v:undefined;
 };
 const visit=(node:HTMLElement,clip:Rect,paintedText=false):boolean=>{
  const s=getComputedStyle(node);
  if(s.display==='none'||s.visibility==='hidden'||s.visibility==='collapse')return true;
  if(!['DIV','SPAN','CANVAS'].includes(node.tagName)||unsupported(node,s)||node.scrollLeft||node.scrollTop)return false;
  for(const pseudo of ['::before','::after']){
   const p=getComputedStyle(node,pseudo);if(p.content!=='none'&&p.content!=='normal')return false;
  }
  const r=rect(node);if(!r)return false;
  const rgba=cssRoundedColor(s.backgroundColor);if(!rgba)return false;
  if(rgba[3]>0){
   // Only opaque CSS background colors are proven equivalent here.
   if(rgba[3]!==1)return false;
   layers.push({kind:'solid',rect:r,rgba,clip});
  }
  if(node instanceof HTMLCanvasElement){
   const raw=getClientRaster(node);
   if(!raw||raw.width!==r.width||raw.height!==r.height)return false;
   layers.push({kind:'raster',rect:r,pixels:raw.pixels.slice(),stride:raw.width*4,clip});return true;
  }
  const hasPaint=node.dataset.vgtkPangoPaint==='cairo-solid'||node.dataset.vgtkPangoPaint==='cairo-transparent';
  if(hasPaint&&(!node.querySelector(':scope > canvas')||cssRoundedColor(s.getPropertyValue('-webkit-text-fill-color'))?.[3]!==0||[...node.children].some(n=>!(n instanceof HTMLCanvasElement))))return false;
  if(!paintedText&&!hasPaint&&[...node.childNodes].some(n=>n.nodeType===Node.TEXT_NODE&&!!n.textContent?.trim()))return false;
  if(!['visible','hidden','clip','auto','scroll'].includes(s.overflowX)||!['visible','hidden','clip','auto','scroll'].includes(s.overflowY))return false;
  if(node.clientWidth!==Math.round(r.width/scale)||node.clientHeight!==Math.round(r.height/scale))return false;
  const clipped=s.overflowX!=='visible'||s.overflowY!=='visible';
  if(clipped&&s.overflowX!==s.overflowY)return false;
  if((s.overflowX==='auto'||s.overflowX==='scroll')&&node.scrollWidth>node.clientWidth||
     (s.overflowY==='auto'||s.overflowY==='scroll')&&node.scrollHeight>node.clientHeight)return false;
  const next=clipped?intersect(clip,r):clip;
  // Only normal flow siblings and registered absolute raster canvases.
  // Arbitrary positioned DOM content could reorder painting.
  for(const child of node.children){
   if(!(child instanceof HTMLElement))return false;
   if(getComputedStyle(child).position==='absolute'&&!(child instanceof HTMLCanvasElement))return false;
   if(!visit(child,next,paintedText||hasPaint))return false;
  }
  return true;
 };
 if(!visit(root,bounds))return;
 // An opaque client backing is mandatory; transparent clients need the
 // renderer's still-unported translucent GTK gadget and backdrop rules.
 const first=layers[0];
 if(first?.kind!=='solid'||first.rgba[3]!==1||first.rect.x!==0||first.rect.y!==0||first.rect.width!==width||first.rect.height!==height)return;
 return {width,height,scale,layers};
}
export function createClientPaintProducer(root:HTMLElement){
 setPixbufRasterPublisher({publish:publishClientRgba,clear:clearClientRaster});
 let disposed=false;activeClientRoots.add(root);
 const listeners=new Set<()=>void>();
 const change=()=>{if(!disposed)for(const f of [...listeners])f();};
 const mutations=new MutationObserver(change);
 mutations.observe(root,{subtree:true,childList:true,characterData:true,attributes:true});
 const resize=new ResizeObserver(change);resize.observe(root);
 const doc=root.ownerDocument,view=doc.defaultView;
 for(const event of ['vgtk:client-raster','focusin','focusout','pointerover','pointerout','input','scroll'])root.addEventListener(event,change,true);
 doc.addEventListener('vgtk:theme-changed',change);
 let scale=view?.devicePixelRatio,media:MediaQueryList|undefined;
 const onScaleChange=()=>{
  if(disposed)return;
  if(scale!==view?.devicePixelRatio){scale=view?.devicePixelRatio;change();}
  watchDpr();
 };
 const watchDpr=()=>{
  media?.removeEventListener('change',onScaleChange);
  media=undefined;
  if(disposed||!view?.matchMedia||typeof scale!=='number')return;
  media=view.matchMedia(`(resolution: ${scale}dppx)`);
  media.addEventListener('change',onScaleChange,{once:true});
 };
 const onResize=()=>{
  if(disposed)return;
  if(scale!==view?.devicePixelRatio){scale=view?.devicePixelRatio;watchDpr();}
  change();
 };
 view?.addEventListener('resize',onResize);
 watchDpr();
 return {snapshot:()=>disposed?undefined:snapshotClientPaint(root),subscribe(listener:()=>void){if(disposed)return()=>{};listeners.add(listener);return()=>listeners.delete(listener);},
 dispose(){if(disposed)return;disposed=true;activeClientRoots.delete(root);mutations.disconnect();resize.disconnect();media?.removeEventListener('change',onScaleChange);media=undefined;listeners.clear();
 for(const event of ['vgtk:client-raster','focusin','focusout','pointerover','pointerout','input','scroll'])root.removeEventListener(event,change,true);
 doc.removeEventListener('vgtk:theme-changed',change);view?.removeEventListener('resize',onResize);}};
}

createClientPaintProducer.groupNativeClientSurface=groupNativeClientSurface;
