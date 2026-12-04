import {createFrameDomCache,type FrameDomCache,identityClientFilter,painterEventRelevant,painterMutationRelevant} from './pixbufPaint';
// GTK button paint adapter. The real control still owns layout, input, focus
// and accessibility; the canvas contains only its CSS gadget paint.
import {gtkButtonBoxPixels,gtkButtonCorePixels,type GtkButtonCoreStyle} from './gtkButtonPaint';
import {parseGtkLinearImage,splitCssList} from './gtkLinearImage';
import {cssRoundedColor,roundedBackdrop,type Corners,type Rgba} from './roundedLabelPaint';
import {gtkBlurExtent,type GtkOutsetShadow} from './gtkOutsetShadow';
import {publishClientRgba,clearClientRaster} from './clientPaintRaster';
type Quad<T>=readonly [T,T,T,T];
function px(v:string):number{return /^-?(?:\d+(?:\.\d*)?|\.\d+)px$/.test(v)?parseFloat(v):NaN;}
function styleFor(node:HTMLElement,frame:FrameDomCache):{core:GtkButtonCoreStyle;outset?:GtkOutsetShadow}|undefined{
 const s=frame.style(node),backdrop=roundedBackdrop(node,frame),background=cssRoundedColor(s.backgroundColor);
 if(s.visibility!=='visible'||!backdrop||!background||s.opacity!=='1'||s.filter!=='none'||s.transform!=='none'||s.mixBlendMode!=='normal')return;
 const borderWidths=[s.borderTopWidth,s.borderRightWidth,s.borderBottomWidth,s.borderLeftWidth].map(px) as unknown as Quad<number>;
 if(borderWidths.some(v=>!Number.isInteger(v)||v<0)||![s.borderTopStyle,s.borderRightStyle,s.borderBottomStyle,s.borderLeftStyle].every(v=>v==='solid'||v==='none'))return;
 const borderColors=[s.borderTopColor,s.borderRightColor,s.borderBottomColor,s.borderLeftColor].map(cssRoundedColor) as unknown as Quad<Rgba|undefined>;
 if(borderColors.some(v=>!v))return;
 const corners=[s.borderTopLeftRadius,s.borderTopRightRadius,s.borderBottomRightRadius,s.borderBottomLeftRadius].map(v=>{const [a,b=a]=v.split(' ');return [px(a),px(b)];}) as unknown as Corners;
 if(corners.some(c=>c.some(v=>!Number.isFinite(v)||v<0)))return;
 if(!['border-box','padding-box'].includes(s.backgroundClip)||!['border-box','padding-box'].includes(s.backgroundOrigin)||!['auto','auto auto'].includes(s.backgroundSize)||!['0% 0%','0px 0px'].includes(s.backgroundPosition))return;
 const image=s.backgroundImage==='none'?undefined:parseGtkLinearImage(s.backgroundImage);
 if(s.backgroundImage!=='none'&&!image)return;
 let inset:GtkButtonCoreStyle['inset'],outset:GtkOutsetShadow|undefined;
 for(const sh of s.boxShadow==='none'?[]:splitCssList(s.boxShadow)){
  const colorText=/rgba?\([^)]*\)/.exec(sh)?.[0];if(!colorText)return;
  const color=cssRoundedColor(colorText);if(!color)return;if(!color[3])continue;
  const inside=/\binset\b/.test(sh),[x,y,radius=0,spread=0]=sh.replace(colorText,'').replace(/\binset\b/,'').trim().split(/\s+/).map(px);
  if(![x,y,radius,spread].every(Number.isInteger)||radius<0)return;
  if(inside){if(inset||radius)return;inset={x,y,spread,color};}else{if(outset)return;outset={x,y,radius,spread,color};}
 }
 return {core:{corners,borderWidths,borderColors:borderColors as Quad<Rgba>,background,backdrop,image,backgroundClip:s.backgroundClip as GtkButtonCoreStyle['backgroundClip'],backgroundOrigin:s.backgroundOrigin as GtkButtonCoreStyle['backgroundOrigin'],inset},outset};
}

type Rect={left:number;top:number;right:number;bottom:number};
const buttonRaster=new WeakMap<HTMLElement,{width:number;height:number;scale:number;offset:number;pixels:Uint32Array}>();
// A text layer may flatten into this already-composed gadget only when
// every pixel of its entire allocation is the same opaque color.
export function gtkButtonSolidRegion(node:HTMLElement,region:Rect,color:Rgba):boolean{
 const raster=buttonRaster.get(node);if(!raster)return false;
 const {width,height,scale,offset,pixels}=raster,r=node.getBoundingClientRect();
 if((r.width+2*offset)*scale!==width||(r.height+2*offset)*scale!==height)return false;
 const [l,t,rr,b]=[(region.left-r.left+offset)*scale,(region.top-r.top+offset)*scale,(region.right-r.left+offset)*scale,(region.bottom-r.top+offset)*scale];
 if(![l,t,rr,b].every(Number.isInteger)||l<0||t<0||rr>width||b>height||rr<=l||b<=t)return false;
 const [red,green,blue,alpha]=color;
 if(alpha!==1)return false;
 const word=(0xff000000|(Math.round(red*255)<<16)|(Math.round(green*255)<<8)|Math.round(blue*255))>>>0;
 for(let y=t;y<b;y++)for(let x=l;x<rr;x++)if(pixels[y*width+x]!==word)return false;
 return true;
}
const inside=(a:Rect,b:Rect)=>a.left>=b.left&&a.top>=b.top&&a.right<=b.right&&a.bottom<=b.bottom;
const intersect=(a:Rect,b:Rect)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;
function pad(r:Rect,n:number):Rect{return {left:r.left-n,top:r.top-n,right:r.right+n,bottom:r.bottom+n};}
// Do not flatten a shadow over a neighboring widget, a non-flat ancestor
// or a clip boundary. Linked button interiors are still independently
// paintable; their overlapping exterior shadows remain browser-owned.
function safeBackdrop(node:HTMLElement,rect:Rect,margin:number,frame:FrameDomCache):boolean{
 const area=pad(rect,margin);
 for(let child=node,parent=node.parentElement;parent;child=parent,parent=parent.parentElement){
  const s=frame.style(parent),r=frame.rect(parent);
  if(s.transform!=='none'||s.clipPath!=='none'||s.opacity!=='1'||!identityClientFilter(parent,s)||s.mixBlendMode!=='normal'||s.backgroundImage!=='none')return false;
  if((s.overflowX!=='visible'||s.overflowY!=='visible')&&!inside(area,r))return false;
  for(const sibling of parent.children){
   if(sibling===child||!sibling.getClientRects().length)continue;
   const ss=frame.style(sibling as HTMLElement);if(ss.visibility!=='visible')continue;
   // Margin is conservative for a neighboring widget's border and shadow.
   if(intersect(area,pad(frame.rect(sibling as HTMLElement),margin?margin:0)))return false;
  }
  const c=cssRoundedColor(s.backgroundColor);
  if(c&&c[3]===1)return inside(area,r);
  if(c&&c[3]!==0)return false;
 }
 return false;
}
export function installGtkButtonDomPaint(doc:Document):()=>void{
 const cache=new Map<HTMLElement,{key:string;canvas:HTMLCanvasElement}>();
 let pending=0,disposed=false;
 const style=doc.createElement('style');
 style.textContent='button[data-vgtk-button-rasterized]{position:relative!important;isolation:isolate}';
 doc.head.append(style);
 const clear=(node:HTMLElement)=>{const old=cache.get(node);if(!old)return;clearClientRaster(old.canvas);old.canvas.remove();cache.delete(node);buttonRaster.delete(node);delete node.dataset.vgtkButtonRasterized;node.dispatchEvent(new Event('vgtk:button-raster',{bubbles:true}));};
 const resize=new ResizeObserver(()=>schedule());
 const observed=new Set<HTMLElement>();
 let observer:MutationObserver|undefined;
 function paint(){
  pending=0;if(disposed)return;
  const win=doc.defaultView!,scale=win.devicePixelRatio??1;
  const nodes=new Set(doc.querySelectorAll<HTMLElement>('button.g-button[data-vgtk]'));
  for(const node of observed)if(!nodes.has(node)){clear(node);resize.unobserve(node);observed.delete(node);}
  if(!nodes.size){observer?.takeRecords();return;}
  const frame=createFrameDomCache(win);
  type WriteOp={node:HTMLElement;old?:{key:string;canvas:HTMLCanvasElement};clear?:true;key?:string;parsed?:{core:GtkButtonCoreStyle;outset?:GtkOutsetShadow};r?:DOMRect;full?:boolean};
  const ops:WriteOp[]=[];
  for(const node of nodes){
   if(!observed.has(node)){observed.add(node);resize.observe(node);}
   if(!node.getClientRects().length){if(cache.has(node))ops.push({node,clear:true});continue;}
   const r=frame.rect(node),s=frame.style(node);
   if(!Number.isInteger(r.width)||!Number.isInteger(r.height)||!Number.isInteger(r.x*scale)||!Number.isInteger(r.y*scale)||!Number.isInteger(scale)||r.width<=2||r.height<=2||!['static','relative'].includes(s.position)||s.clipPath!=='none'||(s.outlineStyle!=='none'&&parseFloat(s.outlineOffset)<0)){if(cache.has(node))ops.push({node,clear:true});continue;}
   const parsed=styleFor(node,frame);if(!parsed){if(cache.has(node))ops.push({node,clear:true});continue;}
   // Empty relief-less buttons have no CSS gadget to replace.
   if(!parsed.core.image&&!parsed.core.background[3]&&!parsed.core.borderColors.some((c,i)=>c[3]&&parsed.core.borderWidths[i])&&!parsed.outset&&!parsed.core.inset){if(cache.has(node))ops.push({node,clear:true});continue;}
   if(!safeBackdrop(node,r,0,frame)){if(cache.has(node))ops.push({node,clear:true});continue;}
   let margin=0,full=false;
   if(parsed.outset){
    const o=parsed.outset;
    margin=Math.max(0,Math.ceil(o.spread+gtkBlurExtent(o.radius)+Math.max(Math.abs(o.x),Math.abs(o.y))));
    full=s.overflowX==='visible'&&s.overflowY==='visible'&&safeBackdrop(node,r,margin,frame)&&s.outlineStyle==='none';
   }
   const key=JSON.stringify([r.width,r.height,scale,parsed,full]);const old=cache.get(node);if(old?.key===key)continue;
   ops.push({node,old,key,parsed,r,full});
  }
  for(const op of ops){
   if(op.clear){clear(op.node);continue;}
   const r=op.r!,parsed=op.parsed!,full=!!op.full,old=op.old;
   try{
    let w=r.width*scale,h=r.height*scale,pixels:Uint32Array,offset=0;
    if(full){
     const box=gtkButtonBoxPixels(r.width,r.height,scale,parsed.core,parsed.outset);w=box.width;h=box.height;pixels=box.pixels;offset=box.margin;
    }else pixels=gtkButtonCorePixels(r.width,r.height,scale,parsed.core);
    const rgba=new Uint8ClampedArray(w*h*4);for(let i=0;i<pixels.length;i++){const v=pixels[i];rgba.set([(v>>>16)&255,(v>>>8)&255,v&255,v>>>24],i*4);}
    const canvas=old?.canvas??doc.createElement('canvas');canvas.dataset.vgtkButtonRaster='';canvas.setAttribute('aria-hidden','true');
    const [t,,,l]=parsed.core.borderWidths;
    Object.assign(canvas.style,{position:'absolute',left:-(l+offset)+'px',top:-(t+offset)+'px',width:w/scale+'px',height:h/scale+'px',maxWidth:'none',maxHeight:'none',pointerEvents:'none',zIndex:'-1'});
    canvas.width=w;canvas.height=h;canvas.getContext('2d')!.putImageData(new ImageData(rgba,w,h),0,0);
    buttonRaster.set(op.node,{width:w,height:h,scale,offset,pixels});
    if(!old)op.node.prepend(canvas);publishClientRgba(canvas,rgba);op.node.dataset.vgtkButtonRasterized=full?'box':'interior';cache.set(op.node,{canvas,key:op.key!});
    op.node.dispatchEvent(new Event('vgtk:button-raster',{bubbles:true}));
   }catch{clear(op.node);}
  }
  observer?.takeRecords();
 }
 function schedule(){if(!disposed&&!pending)pending=doc.defaultView!.requestAnimationFrame(paint);}
 const hasButtons=()=>observed.size>0||doc.querySelector('button.g-button[data-vgtk]')!==null;
 observer=new MutationObserver(records=>{if(painterMutationRelevant(records,doc,()=>observed.size>0))schedule();});
 observer.observe(doc.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['class','style','hidden','disabled','aria-disabled','aria-checked','data-vgtk-inactive']});
 const onPointerOrFocus=(event:Event)=>{if(painterEventRelevant(event,hasButtons,'button.g-button[data-vgtk], [data-vgtk]'))schedule();};
 const pointerEvents=['pointerover','pointerout','pointerdown','pointerup','focusin','focusout'];
 const globalEvents=['transitionend','vgtk:theme-changed'];
 for(const e of pointerEvents)doc.addEventListener(e,onPointerOrFocus,true);
 for(const e of globalEvents)doc.addEventListener(e,schedule,true);
 const onScroll=(event:Event)=>{if(painterEventRelevant(event,hasButtons))schedule();};
 doc.defaultView?.addEventListener('resize',schedule);doc.defaultView?.addEventListener('scroll',onScroll,true);schedule();
 return ()=>{disposed=true;observer?.disconnect();resize.disconnect();if(pending)doc.defaultView?.cancelAnimationFrame(pending);for(const e of pointerEvents)doc.removeEventListener(e,onPointerOrFocus,true);for(const e of globalEvents)doc.removeEventListener(e,schedule,true);doc.defaultView?.removeEventListener('resize',schedule);doc.defaultView?.removeEventListener('scroll',onScroll,true);for(const node of cache.keys())clear(node);style.remove();};
}
