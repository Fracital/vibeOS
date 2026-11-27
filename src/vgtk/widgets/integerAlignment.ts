// gtk_widget_adjust_size_allocation: centered allocations use integer
// (allocation - natural) / 2, not browser fractional flex alignment.
// Relative layout offsets preserve requisition without resampling an
// already-rasterized, fractionally translated compositor layer.
const installed=new WeakSet<Document>();
const attribute='data-vgtk-integer-align';
const xProperty='--vgtk-integer-align-x',yProperty='--vgtk-integer-align-y';
function install(doc:Document):void{
 if(installed.has(doc))return;
 const style=doc.createElement('style');
 style.textContent=`[${attribute}]{position:relative!important;left:var(${xProperty},0px)!important;top:var(${yProperty},0px)!important}`;
 doc.head.append(style);installed.add(doc);
}
interface AlignmentEntry{x:boolean;y:boolean;original:string;applied?:string;relative:boolean}
export class IntegerAlignment {
 private readonly entries=new Map<HTMLElement,AlignmentEntry>();
 private readonly observer:ResizeObserver;
 private frame=0;
 constructor(private readonly parent:HTMLElement){
  install(parent.ownerDocument);
  this.observer=new ResizeObserver(()=>this.schedule());this.observer.observe(parent);
 }
 set(node:HTMLElement,x:boolean,y:boolean):void{
  if(!x&&!y){this.remove(node);return;}
  const old=this.entries.get(node);
  if(old){old.x=x;old.y=y;}else{this.entries.set(node,{x,y,original:node.style.translate,relative:false});this.observer.observe(node);}
  this.schedule();
 }
 remove(node:HTMLElement):void{
  const old=this.entries.get(node);if(!old)return;
  this.clearCorrection(node,old);this.entries.delete(node);this.observer.unobserve(node);
 }
 private clearCorrection(node:HTMLElement,e:AlignmentEntry):void{
  if(e.relative){node.removeAttribute(attribute);node.style.removeProperty(xProperty);node.style.removeProperty(yProperty);e.relative=false;}
  if(e.applied!==undefined){
   // Do not erase a newer author/caller style change.
   if(node.style.translate===e.applied)node.style.translate=e.original;
   e.applied=undefined;
  }
  e.original=node.style.translate;
 }
 private schedule():void{
  if(!this.frame)this.frame=requestAnimationFrame(()=>{this.frame=0;this.update();});
 }
 update():void{
  if(!this.parent.isConnected)return;
  const p=this.parent.getBoundingClientRect();
  for(const [node,e] of this.entries){
   if(!node.getClientRects().length)continue;
   // Inspect uncorrected layout, including newly changed positioning.
   this.clearCorrection(node,e);
   const style=getComputedStyle(node);
   const flow=node.parentElement===this.parent&&(style.position==='static'||style.position==='relative')&&
    [style.left,style.right,style.top,style.bottom].every(v=>v==='auto'||v==='0px')&&
    style.transform==='none'&&style.translate==='none'&&style.rotate==='none'&&style.scale==='none';
   const r=node.getBoundingClientRect();
   const delta=(n:number)=>Math.floor(n+1e-6)-n;
   const dx=e.x?delta(r.left-p.left):0,dy=e.y?delta(r.top-p.top):0;
   if(!dx&&!dy)continue;
   if(flow){
    // Relative positioning leaves the item's flow footprint unchanged.
    // The style rule is removable; no caller's inline insets are replaced.
    node.style.setProperty(xProperty,dx+'px');node.style.setProperty(yProperty,dy+'px');
    node.setAttribute(attribute,'');e.relative=true;
   }else{
    // Absolute/fixed/sticky, transformed or otherwise constrained children
    // retain the legacy visual correction rather than changing layout.
    node.style.translate=dx+'px '+dy+'px';e.applied=node.style.translate;
   }
  }
 }
 dispose():void{cancelAnimationFrame(this.frame);for(const node of [...this.entries.keys()])this.remove(node);this.observer.disconnect();}
}
