// FreeType 2.13.3 autofit/afhints.c: outline topology and interpolation.
import {ftMulFix,ftDivFix} from './ftcalc.js';
import type {FtOutline} from './ttgload.js';
export const NONE=4, RIGHT=1, LEFT=-1, UP=2, DOWN=-2;
export const CONTROL=3, WEAK=16, TOUCH_Y=8;
export interface AfPoint {
 fx:number;fy:number;x:number;y:number;ox:number;oy:number;flags:number;
 inDir:number;outDir:number;prev:number;next:number;u:number;v:number;
}
export interface AfHints {points:AfPoint[];contours:number[];major:number;scale:number;upem:number}
export function afDirection(dx:number,dy:number):number {
 let dir:number,ll:number,ss:number;
 if(dy>=dx){if(dy>=-dx){dir=UP;ll=dy;ss=dx;}else{dir=LEFT;ll=-dx;ss=dy;}}
 else if(dy>=-dx){dir=RIGHT;ll=dx;ss=dy;}else{dir=DOWN;ll=-dy;ss=dx;}
 return ll<=14*Math.abs(ss)?NONE:dir;
}
function hypot(x:number,y:number){x=Math.abs(x);y=Math.abs(y);return Math.max(x,y)+(3*Math.min(x,y)>>3);}
function cornerFlat(x:number,y:number,a:number,b:number){const h=hypot(x+a,y+b);return hypot(x,y)+hypot(a,b)-h<(h>>4);}
export function afReload(o:FtOutline,xScale:number,yScale:number,upem:number):AfHints {
 const points:AfPoint[]=o.points.map(p=>({fx:p.x,fy:p.y,x:ftMulFix(p.x,xScale),y:ftMulFix(p.y,yScale),ox:ftMulFix(p.x,xScale),oy:ftMulFix(p.y,yScale),flags:p.tag===0?1:p.tag===2?2:0,inDir:NONE,outDir:NONE,prev:0,next:0,u:0,v:0}));
 const contours:number[]=[];let start=0,area=0;const near=Math.trunc(20*upem/2048);
 for(const end of o.contours){
  contours.push(start);
  for(let i=start;i<=end;i++){let p=points[i],prev=points[i===start?end:i-1];p.prev=i===start?end:i-1;p.next=i===end?start:i+1;if(Math.abs(p.fx-prev.fx)+Math.abs(p.fy-prev.fy)<near)prev.flags|=32;area+=(p.fx-prev.fx)*(p.fy+prev.fy);}
  let first=start,point=first,prev=points[first].prev;
  while(prev!==first){let a=points[point],b=points[prev];if(Math.abs(a.fx-b.fx)+Math.abs(a.fy-b.fy)>=2*near-1)break;point=prev;prev=points[prev].prev;}
  first=point;let curr=first,next=first,dx=0,dy=0;points[curr].u=first;points[first].v=curr;
  do{
   point=next;next=points[point].next;dx+=points[next].fx-points[point].fx;dy+=points[next].fy-points[point].fy;
   if(Math.abs(dx)+Math.abs(dy)<near){points[next].flags|=WEAK;continue;}
   points[curr].u=next;points[next].v=curr;
   const d=afDirection(dx,dy);points[curr].outDir=d;
   for(curr=points[curr].next;curr!==next;curr=points[curr].next){points[curr].inDir=d;points[curr].outDir=d;}
   points[next].inDir=d;points[curr].u=first;points[first].v=curr;dx=dy=0;
  }while(next!==first);
  start=end+1;
 }
 for(const p of points){
  if(p.flags&WEAK)continue;
  if(p.inDir===NONE&&p.outDir===NONE){const n=points[p.u],v=points[p.v];if(((p.fx-v.fx)^(n.fx-p.fx))>=0&&((p.fy-v.fy)^(n.fy-p.fy))>=0){p.flags|=WEAK;v.u=p.u;n.v=p.v;}}
 }
 for(const p of points){
  if(p.flags&WEAK)continue;
  if(p.flags&CONTROL)p.flags|=WEAK;
  else if(p.outDir===p.inDir){if(p.outDir!==NONE)p.flags|=WEAK;else {const n=points[p.u],v=points[p.v];if(cornerFlat(p.fx-v.fx,p.fy-v.fy,n.fx-p.fx,n.fy-p.fy)){v.u=p.u;n.v=p.v;p.flags|=WEAK;}}}
  else if(p.inDir===-p.outDir)p.flags|=WEAK;
 }
 return {points,contours,major:area>=0?LEFT:RIGHT,scale:yScale,upem};
}
export function afAlignWeak(h:AfHints):void{
 const p=h.points;
 const interp=(from:number,to:number,r1:number,r2:number)=>{
  if(p[r1].oy>p[r2].oy)[r1,r2]=[r2,r1];const a=p[r1],b=p[r2];
  const scale=a.oy===b.oy?0:ftDivFix(b.y-a.y,b.oy-a.oy);
  for(let i=from;i<=to;i++){const x=p[i].oy;p[i].y=x<=a.oy?x+a.y-a.oy:x>=b.oy?x+b.y-b.oy:a.y+ftMulFix(x-a.oy,scale);}
 };
 for(let j=0;j<h.contours.length;j++){
  const start=h.contours[j],end=(h.contours[j+1]??p.length)-1,touched:number[]=[];
  for(let i=start;i<=end;i++)if(p[i].flags&TOUCH_Y)touched.push(i);
  if(touched.length===1){const t=touched[0],d=p[t].y-p[t].oy;for(let i=start;i<=end;i++)if(i!==t)p[i].y+=d;}
  else if(touched.length){for(let i=1;i<touched.length;i++)interp(touched[i-1]+1,touched[i]-1,touched[i-1],touched[i]);interp(touched.at(-1)!+1,end,touched.at(-1)!,touched[0]);interp(start,touched[0]-1,touched.at(-1)!,touched[0]);}
 }
}
