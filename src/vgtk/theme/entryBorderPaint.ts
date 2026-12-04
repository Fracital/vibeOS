// GTK gtkrenderbackground.c, gtkrenderborder.c and gtkcssshadowvalue.c:
// solid background, zero-blur inset shadow clipped to the padding box,
// then uniform solid border with the EVEN_ODD fill rule.
import {CairoFixedPath} from './cairo/cairoPathFixed';
import {fillCoverage} from './cairo/cairoFillCoverage';
import {appendRoundedBox,cssRoundedColor,roundedBackdrop,type Corners,type Rgba} from './roundedLabelPaint';
import {cairoSolidArgb32} from './cairo/cairoColor';
import {combine32,PixmanOperator} from './cairo/pixmanCombine32';
import {publishClientRgba,clearClientRaster} from './clientPaintRaster';
import {canvasPaintEnabled,createFrameDomCache,painterEventRelevant,painterMutationRelevant} from './pixbufPaint';

export interface EntryBorderStyle {
 corners:Corners;
 background:Rgba;
 backdrop:Rgba;
 border:Rgba;
 borderWidth:number;
 backgroundClip:'border-box'|'padding-box';
 inset?:{spread:number;color:Rgba};
}
export function entryBorderPixels(width:number,height:number,scale:number,style:EntryBorderStyle):Uint8ClampedArray<ArrayBuffer>{
 const w=Math.round(width*scale),h=Math.round(height*scale),b=style.borderWidth;
 if(w<=0||h<=0||w*h>16777216||b<0||width<=2*b||height<=2*b)throw Error('Invalid entry border geometry');
 const bounds={x:0,y:0,width:w,height:h};
 const shrink=(n:number):Corners=>style.corners.map(([x,y])=>x>n&&y>n?[x-n,y-n]:[0,0]) as unknown as Corners;
 const box=(path:CairoFixedPath,inset:number)=>appendRoundedBox(path,inset,inset,width-2*inset,height-2*inset,scale,shrink(inset));
 const mask=(outer:number,inner?:number)=>{
  const path=new CairoFixedPath();box(path,outer);if(inner!==undefined&&width>2*inner&&height>2*inner)box(path,inner);
  return fillCoverage(path,bounds,inner===undefined?0:1,0);
 };
 const bg=cairoSolidArgb32(...style.backdrop),pixels=new Uint32Array(w*h);pixels.fill(bg);
 const lerp=(v:number,a:number)=>{const t=v*a+127;return (t+(t>>8))>>8;};
 const draw=(coverage:Uint8Array,color:Rgba)=>{
  const src=cairoSolidArgb32(...color);
  for(let i=0;i<pixels.length;i++){
   const a=coverage[i];if(!a)continue;
   if(color[3]===1&&(pixels[i]>>>24)===255){
    let v=0xff000000;for(const shift of [16,8,0])v|=Math.min(255,lerp((src>>>shift)&255,a)+lerp((pixels[i]>>>shift)&255,255-a))<<shift;pixels[i]=v>>>0;
   }else pixels[i]=combine32(PixmanOperator.OVER,pixels[i],src,a);
  }
 };
 draw(mask(style.backgroundClip==='padding-box'?b:0),style.background);
 // The zero-offset inset ring is geometrically contained by the padding
 // clip; multiplying two antialias masks would incorrectly soften the edge.
 if(style.inset&&style.inset.spread>0&&style.inset.color[3]>0)draw(mask(b,b+style.inset.spread),style.inset.color);
 if(b)draw(mask(0,b),style.border);
 const out=new Uint8ClampedArray(w*h*4);for(let i=0;i<pixels.length;i++){const v=pixels[i];out[i*4]=(v>>>16)&255;out[i*4+1]=(v>>>8)&255;out[i*4+2]=v&255;out[i*4+3]=v>>>24;}
 return out;
}
function insetShadow(value:string):EntryBorderStyle['inset']|false|undefined{
 if(value==='none')return;
 const colorText=/rgba?\([^)]*\)/.exec(value)?.[0],color=colorText&&cssRoundedColor(colorText);if(!color||!value.includes('inset'))return false;
 const words=value.replace(colorText!,'').replace('inset','').trim().split(/\s+/);
 if(words.length!==4||words.slice(0,3).some(v=>parseFloat(v)!==0)||!/^-?\d+(?:\.\d+)?px$/.test(words[3]))return false;
 const spread=parseFloat(words[3]);if(spread<0)return false;
 return {color,spread};
}
const installed=new WeakSet<Document>();
export function installEntryBorderPaint(doc:Document):void{
 if(!canvasPaintEnabled(doc))return;
 if(installed.has(doc))return;installed.add(doc);
 const cache=new WeakMap<HTMLElement,{key:string;canvas:HTMLCanvasElement}>();
 let pending=false,observer:MutationObserver|undefined;
 const observed=new Set<HTMLElement>(),resize=new ResizeObserver(()=>schedule());
 const schedule=()=>{if(!pending){pending=true;doc.defaultView?.requestAnimationFrame(paint);}};
 function paint(){
  pending=false;
  const nodes=new Set(doc.querySelectorAll<HTMLElement>('.g-entry[data-vgtk]'));
  for(const node of observed)if(!nodes.has(node)){resize.unobserve(node);observed.delete(node);}
  if(!nodes.size){observer?.takeRecords();return;}
  const win=doc.defaultView!;
  const frame=createFrameDomCache(win),scale=win.devicePixelRatio??1;
  type WriteOp={node:HTMLElement;old?:{key:string;canvas:HTMLCanvasElement};clear?:true;key?:string;r?:DOMRect;b?:number;style?:EntryBorderStyle;animate?:boolean};
  const ops:WriteOp[]=[];
  for(const node of nodes){
   if(!observed.has(node)){resize.observe(node);observed.add(node);}
   const old=cache.get(node),s=frame.style(node),r=frame.rect(node);
   const border=cssRoundedColor(s.borderTopColor),background=cssRoundedColor(s.backgroundColor),backdrop=roundedBackdrop(node,frame),inset=insetShadow(s.boxShadow);
   const widths=[s.borderTopWidth,s.borderRightWidth,s.borderBottomWidth,s.borderLeftWidth].map(parseFloat),b=widths[0];
   const corner=(v:string)=>{const [x,y=x]=v.split(' ');return [x.endsWith('%')?parseFloat(x)*r.width/100:parseFloat(x),y.endsWith('%')?parseFloat(y)*r.height/100:parseFloat(y)] as const;};
   const corners=[s.borderTopLeftRadius,s.borderTopRightRadius,s.borderBottomRightRadius,s.borderBottomLeftRadius].map(corner) as unknown as Corners;
   const eligible=r.width>2*b&&r.height>2*b&&b>0&&widths.every(v=>v===b)&&[s.borderTopStyle,s.borderRightStyle,s.borderBottomStyle,s.borderLeftStyle].every(v=>v==='solid')&&[s.borderRightColor,s.borderBottomColor,s.borderLeftColor].every(v=>v===s.borderTopColor)&&border&&background&&backdrop&&inset!==false&&['border-box','padding-box'].includes(s.backgroundClip)&&s.backgroundImage==='none'&&s.borderImageSource==='none'&&s.opacity==='1'&&s.transform==='none'&&s.filter==='none'&&s.mixBlendMode==='normal'&&Number.isInteger(r.width)&&Number.isInteger(r.height)&&Number.isInteger(r.x*scale)&&Number.isInteger(r.y*scale);
   if(!eligible){if(old)ops.push({node,old,clear:true});continue;}
   const style:EntryBorderStyle={corners,background:background!,backdrop:backdrop!,border:border!,borderWidth:b,backgroundClip:s.backgroundClip as EntryBorderStyle['backgroundClip'],inset:inset||undefined};
   const key=JSON.stringify([r.width,r.height,scale,style]);
   const animate=node.getAnimations().some(animation=>animation.playState==='running');
   if(old?.key!==key)ops.push({node,old,key,r,b,style,animate});
   else if(animate)ops.push({node,animate:true});
  }
  for(const op of ops){
   if(op.clear&&op.old){clearClientRaster(op.old.canvas);op.old.canvas.remove();cache.delete(op.node);op.node.removeAttribute('data-vgtk-entry-painted');continue;}
   if(op.key){
    const canvas=op.old?.canvas??doc.createElement('canvas');canvas.setAttribute('aria-hidden','true');
    Object.assign(canvas.style,{position:'absolute',left:-op.b!+'px',top:-op.b!+'px',width:op.r!.width+'px',height:op.r!.height+'px',pointerEvents:'none',zIndex:'0'});
    canvas.width=Math.round(op.r!.width*scale);canvas.height=Math.round(op.r!.height*scale);
    const data=entryBorderPixels(op.r!.width,op.r!.height,scale,op.style!);canvas.getContext('2d')!.putImageData(new ImageData(data,canvas.width,canvas.height),0,0);
    if(!op.old)op.node.prepend(canvas);publishClientRgba(canvas,data);op.node.dataset.vgtkEntryPainted='';cache.set(op.node,{key:op.key,canvas});
   }
   if(op.animate)schedule();
  }
  observer?.takeRecords();
 }
 observer=new MutationObserver(records=>{if(painterMutationRelevant(records,doc,()=>observed.size>0))schedule();});
 observer.observe(doc.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['style','class','hidden','aria-disabled']});
 const hasEntries=()=>observed.size>0||doc.querySelector('.g-entry[data-vgtk]')!==null;
 const onEvent=(event:Event)=>{if(painterEventRelevant(event,hasEntries,'.g-entry[data-vgtk], [data-vgtk]'))schedule();};
 for(const event of ['focusin','focusout','pointerover','pointerout'])doc.addEventListener(event,onEvent,true);
 for(const event of ['transitionend','vgtk:theme-changed'])doc.addEventListener(event,schedule,true);
 doc.defaultView?.addEventListener('resize',schedule);schedule();
}
