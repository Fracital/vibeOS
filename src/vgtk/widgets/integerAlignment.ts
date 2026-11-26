// gtk_widget_adjust_size_allocation: centered allocations use integer
// (allocation - natural) / 2, not browser fractional flex alignment.
// Keep intrinsic requisition and normal flex/grid layout; translate only
// the centered cross-axis allocation by its fractional remainder.
export class IntegerAlignment {
 private readonly entries=new Map<HTMLElement,{x:boolean;y:boolean;dx:number;dy:number;original:string}>();
 private readonly observer:ResizeObserver;
 private frame=0;
 constructor(private readonly parent:HTMLElement){
  this.observer=new ResizeObserver(()=>this.schedule());this.observer.observe(parent);
 }
 set(node:HTMLElement,x:boolean,y:boolean):void{
  if(!x&&!y){this.remove(node);return;}
  const old=this.entries.get(node);
  if(old){old.x=x;old.y=y;}else{this.entries.set(node,{x,y,dx:0,dy:0,original:node.style.translate});this.observer.observe(node);}
  this.schedule();
 }
 remove(node:HTMLElement):void{
  const old=this.entries.get(node);if(!old)return;
  node.style.translate=old.original;this.entries.delete(node);this.observer.unobserve(node);
 }
 private schedule():void{
  if(!this.frame)this.frame=requestAnimationFrame(()=>{this.frame=0;this.update();});
 }
 update():void{
  if(!this.parent.isConnected)return;
  const p=this.parent.getBoundingClientRect();
  for(const [node,e] of this.entries){
   if(!node.getClientRects().length)continue;
   const r=node.getBoundingClientRect(),x=r.left-p.left-e.dx,y=r.top-p.top-e.dy;
   const delta=(n:number)=>Math.floor(n+1e-6)-n;
   const dx=e.x?delta(x):0,dy=e.y?delta(y):0;
   if(Math.abs(dx-e.dx)<1e-6&&Math.abs(dy-e.dy)<1e-6)continue;
   e.dx=dx;e.dy=dy;node.style.translate=dx||dy?dx+'px '+dy+'px':e.original;
  }
 }
 dispose():void{cancelAnimationFrame(this.frame);for(const node of [...this.entries.keys()])this.remove(node);this.observer.disconnect();}
}
