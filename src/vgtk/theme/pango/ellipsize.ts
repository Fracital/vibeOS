// Pango 1.56.4 ellipsize.c: logical cluster gap expansion and run splitting.
import type {PangoRun,PangoGlyph} from './layout.js';
import {visualOrder} from '../fribidi/bidi.js';
import {type PangoFont} from './font.js';

type Cluster={run:PangoRun;start:number;end:number;width:number;left:number;right:number};
export function ellipsizeRuns(runs:PangoRun[],goal:number,mode:number,
 shape:(cluster:number)=>{font:PangoFont;glyphs:PangoGlyph[]},
 boundary:(byte:number)=>boolean):PangoRun[]{
 const logical=[...runs].sort((a,b)=>a.start-b.start),clusters:Cluster[]=[];
 let total=0;
 for(const run of logical){
  const starts=[...new Set(run.glyphs.map(g=>g.cluster))].sort((a,b)=>a-b);
  for(let i=0;i<starts.length;i++){
   const start=starts[i],end=starts[i+1]??run.start+run.length;
   const width=run.glyphs.filter(g=>g.cluster===start).reduce((a,g)=>a+g.width,0);
   clusters.push({run,start,end,width,left:total,right:total+width});total+=width;
  }
 }
 if(total<=goal||!clusters.length)return runs;
 const center=mode===1?0:mode===2?Math.trunc(total/2):total;
 let a=clusters.findIndex(c=>c.right>center);if(a<0)a=clusters.length-1;
 let b=a;
 while(a>0&&!boundary(clusters[a].start))a--;
 while(b+1<clusters.length&&!boundary(clusters[b].end))b++;
 let ell=shape(clusters[a].start),ew=ell.glyphs.reduce((sum,g)=>sum+g.width,0);
 const current=()=>total-(clusters[b].right-clusters[a].left)+ew;
 while(current()>goal){
  let lo=a,hi=b;
  while(lo>0){lo--;if(boundary(clusters[lo].start)&&clusters[lo].width)break;}
  while(hi+1<clusters.length){hi++;if(boundary(clusters[hi].end)&&clusters[hi].width)break;}
  if(clusters[lo].left===clusters[a].left&&clusters[hi].right===clusters[b].right)break;
  if(clusters[hi].right===clusters[b].right||
    (clusters[lo].left!==clusters[a].left&&center-clusters[lo].left<clusters[hi].right-center)){
   a=lo;ell=shape(clusters[a].start);ew=ell.glyphs.reduce((sum,g)=>sum+g.width,0);
  }else b=hi;
 }
 const start=clusters[a].start,end=clusters[b].end,level=Math.min(...clusters.slice(a,b+1).map(c=>c.run.level));
 const result:PangoRun[]=[];
 const slice=(r:PangoRun,l:number,h:number)=>{
  if(h>l)result.push({...r,start:l,length:h-l,glyphs:r.glyphs.filter(g=>g.cluster>=l&&g.cluster<h)});
 };
 for(const r of logical)if(r.start<start)slice(r,r.start,Math.min(start,r.start+r.length));
 const glyphs=ell.glyphs.map(g=>({...g,cluster:start}));glyphs.at(-1)!.width+=Math.max(goal-current(),0);
 result.push({start,length:end-start,level,flags:130,font:ell.font,glyphs,style:clusters[a].run.style,rise:0});
 for(const r of logical)if(r.start+r.length>end)slice(r,Math.max(end,r.start),r.start+r.length);
 return visualOrder(result,result.map(r=>r.level));
}
