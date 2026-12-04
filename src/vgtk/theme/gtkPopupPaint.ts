// GTK CSD popup decoration and menu background are drawn into one
// transparent GDK surface. Keep the shadow under the antialiased menu
// corners; presentation then composites this surface exactly once.
import {gtkOutsetShadowOver,type GtkOutsetShadow} from './gtkOutsetShadow';
import {gtkButtonCorePixels,type GtkButtonCoreStyle} from './gtkButtonPaint';
import {cssRoundedColor,type Corners} from './roundedLabelPaint';
import {splitCssList} from './gtkLinearImage';
import {canvasPaintEnabled} from './pixbufPaint';

type Rect={x:number;y:number;width:number;height:number};
export function gtkPopupPixels(width:number,height:number,scale:number,box:Rect,decorationCorners:Corners,menu:GtkButtonCoreStyle,shadows:readonly GtkOutsetShadow[]):Uint8ClampedArray<ArrayBuffer>{
 const w=width*scale,h=height*scale,bw=box.width*scale,bh=box.height*scale,x=box.x*scale,y=box.y*scale;
 if(![width,height,scale,...Object.values(box)].every(Number.isInteger)||scale<1||w<1||h<1||w*h>16777216||bw<1||bh<1||x<0||y<0||x+bw>w||y+bh>h)throw Error('Invalid GTK popup allocation');
 const pixels=new Uint32Array(w*h);
 // CSS places the topmost shadow first. GTK stores the paint order.
 for(let i=shadows.length-1;i>=0;i--)gtkOutsetShadowOver(pixels,w,h,scale,{...box,corners:decorationCorners},shadows[i]);
 const backing=new Uint32Array(bw*bh);
 for(let i=0;i<bh;i++)backing.set(pixels.subarray((y+i)*w+x,(y+i)*w+x+bw),i*bw);
 const core=gtkButtonCorePixels(box.width,box.height,scale,menu,backing);
 for(let i=0;i<bh;i++)pixels.set(core.subarray(i*bw,(i+1)*bw),(y+i)*w+x);
 const rgba=new Uint8ClampedArray(w*h*4);
 for(let i=0;i<pixels.length;i++){
  const p=pixels[i],a=p>>>24,f=a?255/a:0;
  rgba[i*4]=Math.round(((p>>>16)&255)*f);rgba[i*4+1]=Math.round(((p>>>8)&255)*f);rgba[i*4+2]=Math.round((p&255)*f);rgba[i*4+3]=a;
 }
 return rgba;
}

const transparent=[0,0,0,0] as const;
const px=(s:string)=>/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)px$/.test(s)?parseFloat(s):NaN;
function corners(s:CSSStyleDeclaration):Corners|undefined{
 const c=[s.borderTopLeftRadius,s.borderTopRightRadius,s.borderBottomRightRadius,s.borderBottomLeftRadius].map(v=>{const [x,y=x]=v.split(' ');return [px(x),px(y)]}) as unknown as Corners;
 return c.every(r=>r.every(n=>Number.isFinite(n)&&n>=0))?c:undefined;
}
export function parsePopupShadows(value:string):GtkOutsetShadow[]|undefined{
 const shadows:GtkOutsetShadow[]=[];
 for(const part of value==='none'?[]:splitCssList(value)){
  const text=/rgba?\([^)]*\)/.exec(part)?.[0],color=text&&cssRoundedColor(text);
  if(!text||!color||/\binset\b/.test(part))return;
  const lengths=part.replace(text,'').trim().split(/\s+/).map(px),[x,y,radius=0,spread=0]=lengths;
  if(lengths.length<2||lengths.length>4||![x,y,radius,spread].every(Number.isInteger)||radius<0)return;
  shadows.push({x,y,radius,spread,color});
 }
 return shadows;
}
const painted='data-vgtk-popup-painted',solid='data-vgtk-popup-solid';
const installed=new WeakSet<Document>();
const paints=new WeakMap<HTMLElement,{canvas:HTMLCanvasElement;decoration:HTMLElement;menu:HTMLElement;key:string}>();
function installStyle(doc:Document){
 if(installed.has(doc))return;installed.add(doc);
 const style=doc.createElement('style');
 style.textContent='[data-vgtk-popup-painted]{box-shadow:none!important;background-color:transparent!important}';
 doc.head.append(style);
}
export function clearGtkPopupPaint(surface:HTMLElement):void{
 const old=paints.get(surface);if(!old)return;
 old.decoration.removeAttribute(painted);old.menu.removeAttribute(painted);old.menu.removeAttribute(solid);old.canvas.remove();paints.delete(surface);
}
function plain(s:CSSStyleDeclaration):boolean{
 return s.backgroundImage==='none'&&s.transform==='none'&&s.filter==='none'&&s.mixBlendMode==='normal'&&s.clipPath==='none'&&s.opacity==='1'&&s.outlineStyle==='none'&&[s.borderTopWidth,s.borderRightWidth,s.borderBottomWidth,s.borderLeftWidth].every(v=>px(v)===0);
}
export function paintGtkPopup(surface:HTMLElement,decoration:HTMLElement,menu:HTMLElement):void{
 if(!canvasPaintEnabled(surface.ownerDocument))return;
 const doc=surface.ownerDocument,scale=doc.defaultView?.devicePixelRatio??1,old=paints.get(surface);
 // Re-read CSS without the renderer's paint suppression.
 decoration.removeAttribute(painted);menu.removeAttribute(painted);
 const sr=surface.getBoundingClientRect(),dr=decoration.getBoundingClientRect(),mr=menu.getBoundingClientRect(),ds=getComputedStyle(decoration),ms=getComputedStyle(menu);
 const box={x:mr.x-sr.x,y:mr.y-sr.y,width:mr.width,height:mr.height};
 const dc=corners(ds),mc=corners(ms),background=cssRoundedColor(ms.backgroundColor),shadows=parsePopupShadows(ds.boxShadow);
 const eligible=[sr.x,sr.y,sr.width,sr.height,...Object.values(box),scale].every(Number.isInteger)&&sr.width>0&&sr.height>0&&box.width>0&&box.height>0&&dr.x===mr.x&&dr.y===mr.y&&dr.width===mr.width&&dr.height===mr.height&&plain(ds)&&plain(ms)&&cssRoundedColor(ds.backgroundColor)?.[3]===0&&ms.boxShadow==='none'&&background?.[3]===1&&dc&&mc&&shadows&&shadows.length>0;
 if(!eligible){clearGtkPopupPaint(surface);return;}
 const bg=ms.backgroundColor,key=JSON.stringify([sr.width,sr.height,scale,box,dc,mc,background,shadows]);
 try{
  installStyle(doc);
  const canvas=old?.canvas??doc.createElement('canvas');
  if(old?.key!==key){
   const style:GtkButtonCoreStyle={corners:mc,borderWidths:[0,0,0,0],borderColors:[transparent,transparent,transparent,transparent],background,backdrop:transparent,backgroundClip:'border-box',backgroundOrigin:'padding-box'};
   const rgba=gtkPopupPixels(sr.width,sr.height,scale,box,dc,style,shadows);
   canvas.width=sr.width*scale;canvas.height=sr.height*scale;
   canvas.getContext('2d')!.putImageData(new ImageData(rgba,canvas.width,canvas.height),0,0);
   Object.assign(canvas.style,{position:'absolute',left:'0',top:'0',width:sr.width+'px',height:sr.height+'px',pointerEvents:'none',zIndex:'0'});
   canvas.dataset.vgtkPopupRaster='';canvas.setAttribute('aria-hidden','true');
   if(!old)surface.prepend(canvas);
   paints.set(surface,{canvas,decoration,menu,key});
  }
  decoration.setAttribute(painted,'');menu.setAttribute(painted,'');menu.setAttribute(solid,bg);
 }catch{clearGtkPopupPaint(surface);}
}
