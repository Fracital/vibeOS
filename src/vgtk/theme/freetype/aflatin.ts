// FreeType 2.13.3 autofit/aflatin.c. Latin light (vertical-only) analysis.
import {afReload,afAlignWeak,NONE,CONTROL,WEAK,TOUCH_Y,type AfHints} from './afhints.js';
import {ttLoadGlyph,ttNominalScale,type FtOutline} from './ttgload.js';
import {TrueTypeCmap} from './ttcmap.js';
import {ftMulFix,ftDivFix} from './ftcalc.js';
import type {SfntFace} from './ttload.js';

interface Segment {first:number;last:number;dir:number;pos:number;delta:number;min:number;max:number;height:number;round:boolean;score:number;link?:Segment;serif?:Segment;edge?:Edge}
interface Bounds {minPos:number;maxPos:number;min:number;max:number;minFlags:number;maxFlags:number;minOn:number;maxOn:number}
const div=(a:number,b:number)=>Math.trunc(a/b);
function segmentBounds(h:AfHints,first:number,last:number):Bounds {
 const p=h.points,b:Bounds={minPos:32000,maxPos:-32000,min:32000,max:-32000,minFlags:0,maxFlags:0,minOn:32000,maxOn:-32000};
 let i=first;for(;;){
  const q=p[i];b.minPos=Math.min(b.minPos,q.fy);b.maxPos=Math.max(b.maxPos,q.fy);
  if(q.fx<b.min){b.min=q.fx;b.minFlags=q.flags;}if(q.fx>b.max){b.max=q.fx;b.maxFlags=q.flags;}
  if(!(q.flags&CONTROL)){b.minOn=Math.min(b.minOn,q.fx);b.maxOn=Math.max(b.maxOn,q.fx);}
  if(i===last)break;i=q.next;
 }
 return b;
}
function fill(s:Segment,b:Bounds,h:AfHints){
 s.pos=(b.minPos+b.maxPos)>>1;s.delta=(b.maxPos-b.minPos)>>1;s.min=b.min;s.max=b.max;s.height=b.max-b.min;
 s.round=!!((b.minFlags|b.maxFlags)&CONTROL)&&b.maxOn-b.minOn<div(h.upem,14);
}
export function afLatinSegments(h:AfHints):Segment[]{
 const p=h.points,segs:Segment[]=[];
 for(const contour of h.contours){
  let i=contour,last=p[i].prev;
  if(Math.abs(p[last].outDir)===1&&Math.abs(p[i].outDir)===1){
   last=i;for(;;){i=p[i].prev;if(Math.abs(p[i].outDir)!==1){i=p[i].next;break;}if(i===last)break;}
  }
  last=i;let passed=false,current:Segment|undefined,previous:Segment|undefined;
  for(;;){
   if(current&&(p[i].outDir!==current.dir||i===last)){
    current.last=i;let b=segmentBounds(h,current.first,i);
    if(!previous||current.first!==previous.last){fill(current,b,h);segs.push(current);previous=current;}
    else if(p[previous.last].inDir===p[i].inDir){previous.last=i;fill(previous,segmentBounds(h,previous.first,i),h);}
    else {
     const pb=segmentBounds(h,previous.first,previous.last);
     if(Math.abs(pb.max-pb.min)>Math.abs(b.max-b.min)){previous.last=i;previous.pos=(Math.min(pb.minPos,b.minPos)+Math.max(pb.maxPos,b.maxPos))>>1;previous.delta=(Math.max(pb.maxPos,b.maxPos)-Math.min(pb.minPos,b.minPos))>>1;}
     else{b.minPos=Math.min(pb.minPos,b.minPos);b.maxPos=Math.max(pb.maxPos,b.maxPos);current.first=previous.first;fill(current,b,h);Object.assign(previous,current);}
    }
    current=undefined;
   }
   if(i===last){if(passed)break;passed=true;}
   if(!current&&(Math.abs(p[i].outDir)===1||i===p[i].prev)){
    current={first:i,last:i,dir:p[i].outDir,pos:0,delta:0,min:0,max:0,height:0,round:false,score:32000};
    if(i===p[i].prev){fill(current,segmentBounds(h,i,i),h);current.round=!!(p[i].flags&CONTROL);segs.push(current);current=undefined;}
   }
   i=p[i].next;
  }
 }
 for(const s of segs){let first=p[s.first],last=p[s.last];if(first.fx<last.fx){if(p[first.prev].fx<first.fx)s.height+=(first.fx-p[first.prev].fx)>>1;if(p[last.next].fx>last.fx)s.height+=(p[last.next].fx-last.fx)>>1;}else{if(p[first.prev].fx>first.fx)s.height+=(p[first.prev].fx-first.fx)>>1;if(p[last.next].fx<last.fx)s.height+=(last.fx-p[last.next].fx)>>1;}}
 return segs;
}
export function afLatinLink(h:AfHints,segs:Segment[],widths:number[]):void {
 const maxWidth=widths.at(-1)??0,threshold=Math.max(1,div(8*h.upem,2048)),lenScore=div(6000*h.upem,2048);
 for(const a of segs)if(a.dir===h.major)for(const b of segs)if(a.dir+b.dir===0&&b.pos>a.pos){
  const len=Math.min(a.max,b.max)-Math.max(a.min,b.min);if(len<threshold)continue;
  const d=b.pos-a.pos,delta=maxWidth?div(d<<10,maxWidth)-1024:0;
  const score=(maxWidth?(delta>10000?32000:delta>0?div(delta*delta,3000):0):d)+div(lenScore,len);
  if(score<a.score){a.score=score;a.link=b;}if(score<b.score){b.score=score;b.link=a;}
 }
 for(const s of segs)if(s.link&&s.link.link!==s){s.serif=s.link.link;s.link=undefined;}
}
function quantize(widths:number[],threshold:number):number[]{
 widths.sort((a,b)=>a-b);if(widths.length<=1)return widths;
 let idx=0,val=widths[0];
 for(let i=1;i<widths.length;i++)if(widths[i]-val>threshold||i===widths.length-1){
  if(widths[i]-val<=threshold&&i===widths.length-1)i++;
  let sum=0,j=idx;for(;j<i;j++){sum+=widths[j];widths[j]=0;}widths[idx]=div(sum,j);
  if(i<widths.length-1){idx=i+1;val=widths[idx];}
 }
 return widths.filter((x,i)=>i===0||x!==0);
}
interface Blue {ref:number;shoot:number;asc:number;desc:number;flags:number;refFit:number;shootFit:number}
export type AfLatinScript='latn'|'hebr'|'arab';
export interface AfLatinMetrics {xScale:number;yScale:number;widths:number[];blues:Blue[];script?:AfLatinScript}
// afblue.dat / afscript.h: script-specific zone strings and standard stems.
const zones:Record<AfLatinScript,[string,number][]>={
 latn:[['THEZOCQS',2],['HEZLOCUS',0],['fijkdbh',2],['uvxzoesc',18],['nrxzoesc',0],['pqgjy',0]],
 hebr:[['בדהחךכםס',2],['בטכםסצ',0],['קךןףץ',0]],
 arab:[['اإلكطظ',2],['تثطظك',0],['ـ',8]],
};
const standard:Record<AfLatinScript,string>={latn:'oO0',hebr:'ם',arab:'لحـ'};
function blueZone(face:SfntFace,cmap:TrueTypeCmap,chars:string,flags:number):Blue|undefined{
 const top=!!(flags&2),flat:number[]=[],round:number[]=[];let asc=0,desc=0;
 for(const ch of chars){const id=cmap.charIndex(ch.charCodeAt(0));if(!id)continue;const o=ttLoadGlyph(face,id),p=o.points;if(p.length<=2)continue;
  let best=-1,first=0,last=-1,contourFirst=-1,contourLast=-1;
  for(const end of o.contours){first=last+1;last=end;if(last<=first)continue;
   for(let i=first;i<=last;i++){const y=p[i].y;if(best<0||(top?y>p[best].y:y<p[best].y)){best=i;if(top)asc=Math.max(asc,y);else desc=Math.min(desc,y);}else if(top)desc=Math.min(desc,y);else asc=Math.max(asc,y);}
   if(best>contourLast){contourFirst=first;contourLast=last;}
  }
  if(best<0)continue;const x=p[best].x,y=p[best].y;let sf=best,sl=best,of=p[best].tag===1?best:-1,ol=of;
  let prev=best,next=best;
  do{prev=prev>contourFirst?prev-1:contourLast;const d=Math.abs(p[prev].y-y);if(d>5&&Math.abs(p[prev].x-x)<=20*d)break;sf=prev;if(p[prev].tag===1){of=prev;if(ol<0)ol=prev;}}while(prev!==best);
  do{next=next<contourLast?next+1:contourFirst;const d=Math.abs(p[next].y-y);if(d>5&&Math.abs(p[next].x-x)<=20*d)break;sl=next;if(p[next].tag===1){ol=next;if(of<0)of=next;}}while(next!==best);
  const isRound=!(of>=0&&ol>=0&&Math.abs(p[ol].x-p[of].x)>div(face.unitsPerEm,14))&&(p[sf].tag!==1||p[sl].tag!==1);
  if(isRound&&(flags&8))continue;
  (isRound?round:flat).push(y);
 }
 if(!flat.length&&!round.length)return;
 flat.sort((a,b)=>a-b);round.sort((a,b)=>a-b);let ref=flat[flat.length>>1]??round[round.length>>1],shoot=round[round.length>>1]??ref;
 if(ref!==shoot&&top!==(shoot>ref))ref=shoot=div(ref+shoot,2);
 return {ref,shoot,asc,desc,flags,refFit:0,shootFit:0};
}
export function afLatinMetrics(face:SfntFace,size26:number,script:AfLatinScript='latn'):AfLatinMetrics {
 const cmap=new TrueTypeCmap(face),id=[...standard[script]].map(c=>cmap.charIndex(c.codePointAt(0)!)).find(Boolean)??0,o=ttLoadGlyph(face,id),h=afReload(o,65536,65536,face.unitsPerEm),segs=afLatinSegments(h);
 afLatinLink(h,segs,[]);const widths=quantize(segs.flatMap((s,i)=>s.link?.link===s&&segs.indexOf(s.link)>i?[Math.abs(s.pos-s.link.pos)]:[]),div(face.unitsPerEm,100));
 const blues=zones[script].map(([chars,flags])=>blueZone(face,cmap,chars,flags)).filter((b):b is Blue=>!!b);
 const sorted=[...blues].sort((a,b)=>(a.flags&2?a.ref:a.shoot)-(b.flags&2?b.ref:b.shoot));
 for(let i=0;i+1<sorted.length;i++){const a=sorted[i],b=sorted[i+1],k=a.flags&2?'shoot':'ref',v=b.flags&2?b.shoot:b.ref;if(a[k]>v)a[k]=v;}
 const xScale=ttNominalScale(face,size26);let yScale=xScale;const blue=blues.find(b=>b.flags&16);
 if(blue){const scaled=ftMulFix(blue.shoot,yScale),fit=(scaled+40)&-64;if(scaled!==fit&&scaled){const ns=div(yScale*fit+div(scaled,2),scaled),max=Math.max(face.unitsPerEm,...blues.flatMap(b=>[b.asc,-b.desc])),d=ftMulFix(max,ns-yScale);if(d>-128&&d<128)yScale=ns;}}
 for(const b of blues){b.refFit=ftMulFix(b.ref,yScale);b.shootFit=ftMulFix(b.shoot,yScale);const d=ftMulFix(b.ref-b.shoot,yScale);if(Math.abs(d)<=48){const a=Math.abs(d),delta=(d<0?-1:1)*(a<32?0:a<48?32:64);b.refFit=(b.refFit+32)&-64;b.shootFit=b.refFit-delta;b.flags|=1;}}
 return {xScale,yScale,widths,blues,script};
}

// af_latin_hints_compute_edges / af_latin_hint_edges, vertical LIGHT mode.
interface Edge {fpos:number;opos:number;pos:number;flags:number;dir:number;segments:Segment[];link?:Edge;serif?:Edge;blue?:number;neutral?:boolean}
const ROUND=1,SERIF=2,DONE=4;
function computeEdges(h:AfHints,segs:Segment[],m:AfLatinMetrics):Edge[]{
 const edges:Edge[]=[],scale=h.scale,threshold=ftDivFix(Math.min(ftMulFix(div(m.widths[0]??div(50*h.upem,2048),5),scale),16),scale);
 const widthThreshold=ftDivFix(32,scale);
 for(const s of segs){
  if(s.height<0||s.delta>widthThreshold||s.dir===NONE)continue;
  let e=edges.find(e=>e.dir===s.dir&&Math.abs(s.pos-e.fpos)<threshold);
  if(!e){let opos=ftMulFix(s.pos,scale);e={fpos:s.pos,opos,pos:opos,dir:s.dir,flags:0,segments:[]};let i=edges.length;while(i>0&&!(edges[i-1].fpos<s.pos||edges[i-1].fpos===s.pos&&s.dir===h.major))i--;edges.splice(i,0,e);}
  e.segments.push(s);
 }
 for(const s of segs)if(s.dir===NONE){const e=edges.find(e=>Math.abs(s.pos-e.fpos)<threshold);if(e)e.segments.push(s);}
 for(const e of edges)for(const s of e.segments)s.edge=e;
 for(const e of edges){
  let rounds=0;
  for(const s of e.segments){
   if(s.round)rounds++;
   const isSerif=!!(s.serif?.edge&&s.serif.edge!==e),other=isSerif?s.serif:s.link;
   if(!other?.edge)continue;
   const prev=isSerif?e.serif:e.link;
   const dest=!prev||Math.abs(s.pos-other.pos)<Math.abs(e.fpos-prev.fpos)?other.edge:prev;
   if(isSerif){e.serif=dest;dest.flags|=SERIF;}else e.link=dest;
  }
  e.flags=rounds&&rounds*2>=e.segments.length?ROUND:0;
  if(e.serif&&e.link)e.serif=undefined;
 }
 return edges;
}
function blueEdges(h:AfHints,edges:Edge[],m:AfLatinMetrics){
 for(const e of edges){
  let best=Math.min(ftMulFix(div(h.upem,40),h.scale),32);
  for(const b of m.blues){
   if(!(b.flags&1))continue;
   const top=!!(b.flags&2),neutral=!!(b.flags&8);if(!neutral&&top===(e.dir===h.major))continue;
   let dist=ftMulFix(Math.abs(e.fpos-b.ref),h.scale);
   if(dist<best){best=dist;e.blue=b.refFit;e.neutral=neutral;}
   if(!neutral&&(e.flags&ROUND)&&dist!==0&&top!==(e.fpos<b.ref)){
    dist=ftMulFix(Math.abs(e.fpos-b.shoot),h.scale);
    if(dist<best){best=dist;e.blue=b.shootFit;e.neutral=neutral;}
   }
  }
 }
}
const pixRound=(x:number)=>(x+32)&-64;
function mulDiv(a:number,b:number,c:number){const x=BigInt(a)*BigInt(b),y=BigInt(c);const neg=(x<0n)!==(y<0n),d=y<0n?-y:y,n=x<0n?-x:x;return Number((neg?-1n:1n)*((n+(d>>1n))/d));}
function alignLinked(base:Edge,stem:Edge){stem.pos=base.pos+stem.opos-base.opos;}
function centerStem(center:number,len:number){const p=pixRound(center),u=len<=64?32:38,d=len<=64?32:26;return Math.abs(center-(p-u))<Math.abs(center-(p+d))?p-u:p+d;}
function hintEdges(edges:Edge[]){
 let anchor:Edge|undefined,serifs=0;
 for(const e of edges){
  if(e.flags&DONE)continue;
  let a=e,b=e.link;
  if(a.blue!==undefined&&b?.blue!==undefined){if(b.neutral){b.blue=undefined;b.neutral=false;}else if(a.neutral){a.blue=undefined;a.neutral=false;}}
  if(a.blue===undefined&&b?.blue!==undefined){a=b;b=e;}
  if(a.blue===undefined)continue;
  a.pos=a.blue;a.flags|=DONE;
  if(b&&b.blue===undefined){alignLinked(a,b);b.flags|=DONE;}
  anchor??=e;
 }
 for(let i=0;i<edges.length;i++){
  const e=edges[i];if(e.flags&DONE)continue;const b=e.link;
  if(!b){serifs++;continue;}
  if(b.blue!==undefined){alignLinked(b,e);e.flags|=DONE;continue;}
  const len=b.opos-e.opos;
  if(!anchor){
   if(len<96){const center=centerStem(e.opos+(len>>1),len);e.pos=center-div(len,2);b.pos=e.pos+len;}else e.pos=pixRound(e.opos);
   anchor=e;e.flags|=DONE;alignLinked(e,b);
  }else{
   const org=anchor.pos+e.opos-anchor.opos,center=org+(len>>1);
   if(b.flags&DONE)e.pos=b.pos-len;
   else if(len<96){const c=centerStem(center,len);e.pos=c-div(len,2);b.pos=c+div(len,2);}
   else{const p1=pixRound(org),p2=pixRound(org+len)-len;e.pos=Math.abs(p1+(len>>1)-center)<Math.abs(p2+(len>>1)-center)?p1:p2;b.pos=e.pos+len;}
   e.flags|=DONE;b.flags|=DONE;
   if(i&&e.pos<edges[i-1].pos&&Math.abs(b.pos-edges[i-1].pos)>16)e.pos=edges[i-1].pos;
  }
 }
 if(serifs||!anchor)for(let i=0;i<edges.length;i++){
  const e=edges[i];if(e.flags&DONE)continue;
  if(e.serif&&Math.abs(e.serif.opos-e.opos)<80)alignLinked(e.serif,e);
  else if(!anchor){e.pos=pixRound(e.opos);anchor=e;}
  else{
   let before=i-1,after=i+1;while(before>=0&&!(edges[before].flags&DONE))before--;while(after<edges.length&&!(edges[after].flags&DONE))after++;
   if(before>=0&&after<edges.length){const a=edges[before],b=edges[after];e.pos=a.opos===b.opos?a.pos:a.pos+mulDiv(e.opos-a.opos,b.pos-a.pos,b.opos-a.opos);}
   else e.pos=anchor.pos+((e.opos-anchor.opos+16)&~31);
  }
  e.flags|=DONE;
  if(i&&e.pos<edges[i-1].pos&&e.link&&Math.abs(e.link.pos-edges[i-1].pos)>16)e.pos=edges[i-1].pos;
  if(i+1<edges.length&&(edges[i+1].flags&DONE)&&e.pos>edges[i+1].pos&&e.link&&i&&Math.abs(e.link.pos-edges[i-1].pos)>16)e.pos=edges[i+1].pos;
 }
}
function alignPoints(h:AfHints,segs:Segment[],edges:Edge[]){
 for(const s of segs)if(s.edge){let i=s.first;for(;;){h.points[i].y=s.edge.pos;h.points[i].flags|=TOUCH_Y;if(i===s.last)break;i=h.points[i].next;}}
 if(edges.length)for(const p of h.points){
  if(p.flags&(TOUCH_Y|WEAK))continue;
  const first=edges[0],last=edges[edges.length-1];
  if(p.fy<=first.fpos)p.y=first.pos+p.oy-first.opos;
  else if(p.fy>=last.fpos)p.y=last.pos+p.oy-last.opos;
  else{
   const i=edges.findIndex(e=>e.fpos>=p.fy),a=edges[i-1],b=edges[i];
   p.y=b.fpos===p.fy?b.pos:a.pos+ftMulFix(p.fy-a.fpos,ftDivFix(b.pos-a.pos,b.fpos-a.fpos));
  }
  p.flags|=TOUCH_Y;
 }
 afAlignWeak(h);
}
// FreeType 2.13.3 afranges.c: af_latn_nonbase_uniranges.
// afglobal.c marks mapped non-base glyphs; aflatin.c skips blue zones
// for them, but still performs normal stem and edge alignment.
const latinNonbaseRanges:readonly (readonly [number,number])[]=[
 [0x005e,0x0060],[0x007e,0x007e],[0x00a8,0x00a9],[0x00ae,0x00b0],
 [0x00b4,0x00b4],[0x00b8,0x00b8],[0x00bc,0x00be],[0x02b9,0x02df],
 [0x02e5,0x02ff],[0x0300,0x036f],[0x1ab0,0x1abe],[0x1dc0,0x1dff],
 [0x2017,0x2017],[0x203e,0x203e],[0xa788,0xa788],[0xa7f8,0xa7fa],
];
const latinNonbaseCache=new WeakMap<SfntFace,Set<number>>();
export function afLatinNonbaseGlyph(face:SfntFace,glyph:number):boolean {
 let ids=latinNonbaseCache.get(face);
 if(!ids){
  ids=new Set();const cmap=new TrueTypeCmap(face);
  for(const [cp,id] of cmap.entries())if(latinNonbaseRanges.some(([a,b])=>a<=cp&&cp<=b))ids.add(id);
  latinNonbaseCache.set(face,ids);
 }
 return ids.has(glyph);
}
// afglobal.c / afranges.c: mapped script and non-base classification.
const scriptRanges:Record<'hebr'|'arab',readonly (readonly [number,number])[]>={
 hebr:[[0x590,0x5ff],[0xfb1d,0xfb4f]],
 arab:[[0x600,0x6ff],[0x750,0x7ff],[0x8a0,0x8ff],[0xfb50,0xfdff],[0xfe70,0xfeff],[0x1ee00,0x1eeff]],
};
const nonbaseRanges:Record<'hebr'|'arab',readonly (readonly [number,number])[]>={
 hebr:[[0x591,0x5bf],[0x5c1,0x5c2],[0x5c4,0x5c5],[0x5c7,0x5c7],[0xfb1e,0xfb1e]],
 arab:[[0x600,0x605],[0x610,0x61a],[0x64b,0x65f],[0x670,0x670],[0x6d6,0x6dc],[0x6df,0x6e4],[0x6e7,0x6e8],[0x6ea,0x6ed],[0x8d3,0x8ff],[0xfbb2,0xfbc1],[0xfe70,0xfe70],[0xfe72,0xfe72],[0xfe74,0xfe74],[0xfe76,0xfe76],[0xfe78,0xfe78],[0xfe7a,0xfe7a],[0xfe7c,0xfe7c],[0xfe7e,0xfe7e]],
};
const scripts=new WeakMap<SfntFace,Map<number,{script:'hebr'|'arab';nonbase:boolean}>>();
function scriptMap(face:SfntFace){
 let m=scripts.get(face);if(m)return m;
 m=new Map();for(const [cp,id] of new TrueTypeCmap(face).entries()){
  for(const script of ['hebr','arab'] as const)if(scriptRanges[script].some(([a,b])=>cp>=a&&cp<=b)){
   m.set(id,{script,nonbase:nonbaseRanges[script].some(([a,b])=>cp>=a&&cp<=b)});break;
  }
 }
 scripts.set(face,m);return m;
}
export function afLatinScript(face:SfntFace,glyph:number):AfLatinScript{return scriptMap(face).get(glyph)?.script??'latn';}
export function afLoadLightGlyph(face:SfntFace,glyph:number,m:AfLatinMetrics):FtOutline{
 const o=ttLoadGlyph(face,glyph),h=afReload(o,m.xScale,m.yScale,face.unitsPerEm),segs=afLatinSegments(h);
 afLatinLink(h,segs,m.widths);const edges=computeEdges(h,segs,m);if(!(m.script&&m.script!=='latn'?scriptMap(face).get(glyph)?.nonbase:afLatinNonbaseGlyph(face,glyph)))blueEdges(h,edges,m);hintEdges(edges);alignPoints(h,segs,edges);
 return {...o,points:h.points.map((p,i)=>({...o.points[i],x:p.x,y:p.y})),advance:pixRound(ftMulFix(o.advance,m.xScale)),flags:0};
}
