// GtkCssGadget slider: paint the solid padding-box background with Cairo's
// rounded path rather than the browser's edge coverage. Keep the transparent
// border and the range's real hit target/allocation in the DOM.
import {cssRoundedColor,roundedBackdrop,roundedLabelPixels,type Corners,type Radius} from './roundedLabelPaint';
import {publishClientRgba,clearClientRaster} from './clientPaintRaster';
import {canvasPaintEnabled} from './pixbufPaint';

export class ScrollbarThumbPaint {
 private canvas?:HTMLCanvasElement;
 private key='';
 private frame=0;
 private observer?:MutationObserver;
 private readonly enabled:boolean;
 constructor(private readonly slider:HTMLElement){
  this.enabled=canvasPaintEnabled(slider.ownerDocument);
  if(!this.enabled)return;
  this.observer=new MutationObserver(()=>this.schedule());
  this.observer.observe(slider,{attributes:true,attributeFilter:['style','class','hidden']});
  this.schedule();
 }
 schedule():void{if(!this.enabled)return;if(!this.frame)this.frame=requestAnimationFrame(()=>{this.frame=0;this.paint();});}
 private clear():void{if(this.canvas){clearClientRaster(this.canvas);this.canvas.remove();}this.canvas=undefined;this.key='';}
 private paint():void{
  const node=this.slider,s=getComputedStyle(node),r=node.getBoundingClientRect(),scale=node.ownerDocument.defaultView?.devicePixelRatio??1;
  const bg=roundedBackdrop(node),color=cssRoundedColor(s.backgroundColor),borders=[s.borderTopWidth,s.borderRightWidth,s.borderBottomWidth,s.borderLeftWidth].map(parseFloat);
  const [t,right,b,left]=borders,w=r.width-left-right,h=r.height-t-b;
  const transparent=[s.borderTopColor,s.borderRightColor,s.borderBottomColor,s.borderLeftColor].every(v=>cssRoundedColor(v)?.[3]===0);
  if(!node.isConnected||w<=0||h<=0||!bg||!color||color[3]!==1||!transparent||s.backgroundClip!=='padding-box'||s.backgroundImage!=='none'||s.boxShadow!=='none'||s.opacity!=='1'||s.transform!=='none'||!Number.isInteger(w)||!Number.isInteger(h)||!Number.isInteger((r.x+left)*scale)||!Number.isInteger((r.y+t)*scale)){this.clear();return;}
  const corner=(v:string):Radius=>{const [x,y=x]=v.split(' ');return [x.endsWith('%')?parseFloat(x)*r.width/100:parseFloat(x),y.endsWith('%')?parseFloat(y)*r.height/100:parseFloat(y)];};
  const outer=[s.borderTopLeftRadius,s.borderTopRightRadius,s.borderBottomRightRadius,s.borderBottomLeftRadius].map(corner);
  const f=Math.min(1,r.width/(outer[0][0]+outer[1][0]),r.width/(outer[2][0]+outer[3][0]),r.height/(outer[0][1]+outer[3][1]),r.height/(outer[1][1]+outer[2][1]));
  const edges=[[left,t],[right,t],[right,b],[left,b]];
  const corners=outer.map(([x,y],i)=>[Math.max(0,x*f-edges[i][0]),Math.max(0,y*f-edges[i][1])]) as unknown as Corners;
  const key=JSON.stringify([w,h,scale,bg,color,corners]);
  if(this.key!==key){
   const c=this.canvas??node.ownerDocument.createElement('canvas');c.setAttribute('aria-hidden','true');
   Object.assign(c.style,{position:'absolute',top:'0',left:'0',width:w+'px',height:h+'px',pointerEvents:'none'});
   c.width=Math.round(w*scale);c.height=Math.round(h*scale);
   const pixels=roundedLabelPixels(w,h,scale,corners,color,bg);c.getContext('2d')!.putImageData(new ImageData(pixels,c.width,c.height),0,0);
   if(!this.canvas)node.append(c);publishClientRgba(c,pixels);this.canvas=c;this.key=key;
  }
  if(node.getAnimations().some(a=>a.playState==='running'))this.schedule();
 }
 dispose():void{this.observer?.disconnect();cancelAnimationFrame(this.frame);this.clear();}
}
