// Pango 1.56.4 shape_tab, insert_run, get_tab_pos and letter spacing.
import type {PangoRun,PangoGlyph} from './layout.js';
import type {PangoTabStop} from './layoutOptions.js';
import {roundUnits} from './font.js';
import {cursorCharacters} from './cursor.js';
type Char={cp:number;start:number;text:string};
const width=(r:PangoRun)=>r.glyphs.reduce((a,g)=>a+g.width,0);
const split=(n:number)=>{let l=Math.trunc(n/2);if(!(n&1023))l=roundUnits(l);return [l,n-l] as const;};
const tabRun=(r:PangoRun,chars:readonly Char[])=>chars.find(c=>c.start===r.start)?.cp===9;
export function spaceRuns(runs:PangoRun[],chars:readonly Char[]){
 const offset=chars[0]?.start??0,bs=new Set(cursorCharacters(chars.map(c=>c.text).join('')).chars.filter(c=>c.boundary).map(c=>c.byte+offset));
 for(const r of runs){
  const n=r.style?.letterSpacing??0;if(!n||!r.glyphs.length||tabRun(r,chars))continue;
  const [l,h]=split(n),gs=r.glyphs;
  for(let i=0;i<gs.length;){
   let j=i+1;while(j<gs.length&&gs[j].cluster===gs[i].cluster)j++;
   if(bs.has(gs[i].cluster)){
    if(i){gs[i].width+=l;gs[i].xOffset+=l;}
    if(j<gs.length)gs[j-1].width+=h;
   }else{
    const g=r.level&1?gs[j-1]:gs[i];if(!g.width)g.xOffset+=r.level&1?l:-h;
   }
   i=j;
  }
  gs[0].width+=l;gs[0].xOffset+=l;gs.at(-1)!.width+=h;
 }
}
export function expandTabs(runs:PangoRun[],chars:readonly Char[],defaultWidth:number,indent:number,tabs:readonly PangoTabStop[]=[]){
 const stops=[...tabs].sort((a,b)=>a.position-b.position);
 let x=0,index=0,active:{glyph:PangoGlyph;pos:number;used:number;align:number;decimal:number}|undefined;
 for(const r of [...runs].sort((a,b)=>a.start-b.start)){
  if(tabRun(r,chars)){
   let pos=0,align=0,decimal=46;
   for(;;index++){
    if(stops.length){
     const s=stops[Math.min(index,stops.length-1)],last=stops.at(-1)!;
     let gap=Math.round((last.position-(stops.at(-2)?.position??0))*1024);
     if(gap<=0)gap=defaultWidth;
     pos=Math.round(s.position*1024)+Math.max(0,index-stops.length+1)*gap;
     align=s.alignment??0;decimal=s.decimal||46;
    }else pos=defaultWidth*index;
    pos-=indent;if(pos>=x+(stops.length?1:Math.trunc(defaultWidth/8)))break;
   }
   const g=r.glyphs[0];g.width=pos-x;active={glyph:g,pos,used:x,align,decimal};x+=g.width;
  }else{
   const w=width(r);
   if(active){
    let adjustment=0,found=false;
    if(active.align===1)adjustment=w;
    else if(active.align===2)adjustment=Math.trunc(w/2);
    else if(active.align===3){
     const logical=chars.filter(c=>c.start>=r.start&&c.start<r.start+r.length),starts=[...new Set(r.glyphs.map(g=>g.cluster))].sort((a,b)=>a-b);
     for(let i=0;i<starts.length&&!found;i++){
      const a=starts[i],b=starts[i+1]??r.start+r.length,cs=logical.filter(c=>c.start>=a&&c.start<b);
      const cw=r.glyphs.filter(g=>g.cluster===a).reduce((s,g)=>s+g.width,0),each=Math.trunc(cw/Math.max(1,cs.length));
      for(const [k,c] of cs.entries()){const adv=each+(k===cs.length-1?cw-each*cs.length:0);if(c.cp===active.decimal){adjustment+=Math.trunc(adv/2);found=true;break;}adjustment+=adv;}
     }
    }
    active.used+=adjustment;const next=Math.max(0,active.pos-active.used);
    x+=next-active.glyph.width;active.glyph.width=next;if(found||!next)active=undefined;
   }
   x+=w;
  }
 }
}
export function trimSpacing(runs:PangoRun[],chars:readonly Char[],rtl:boolean){
 const reversed=rtl&&runs.some(r=>tabRun(r,chars)),order=reversed?[...runs].reverse():runs;
 let correction=0;
 for(const [i,r] of order.entries()){
  const gs=r.glyphs;if(!gs.length)continue;
  if(tabRun(r,chars)){gs[0].width=Math.max(0,gs[0].width+correction);correction=0;continue;}
  const [l,h]=split(r.style?.letterSpacing??0);
  const prev=order[i+(reversed?1:-1)],next=order[i+(reversed?-1:1)];
  const left=gs.find(g=>g.width),right=[...gs].reverse().find(g=>g.width);
  if(left&&(!gs[0].width||!prev||tabRun(prev,chars))){if(gs[0].width)correction+=l;left.width-=l;left.xOffset-=l;}
  if(right&&(!gs.at(-1)!.width||!next||tabRun(next,chars))){if(gs.at(-1)!.width)correction+=h;right.width=Math.max(0,right.width-h);}
 }
}
