// Pango 1.56.4 pango-layout.c justify_words / justify_clusters.
import type {PangoRun,PangoGlyph} from './layout.js';
import {roundUnits} from './font.js';
import {cursorCharacters} from './cursor.js';
export function justifyRuns(runs:PangoRun[],chars:readonly {cp:number;start:number;text:string}[],goal:number){
 const extra=goal-runs.reduce((s,r)=>s+r.glyphs.reduce((a,g)=>a+g.width,0),0);
 if(extra<=0)return;
 const hinted=(extra&1023)===0,spaces:PangoGlyph[]=[];
 for(const r of runs)for(const g of [...r.glyphs].sort((a,b)=>a.cluster-b.cluster)){
  const cp=chars.find(c=>c.start===g.cluster)?.cp;
  if(g.width&&(cp===32||cp===0xa0))spaces.push(g);
 }
 const total=spaces.reduce((s,g)=>s+g.width,0);
 if(total){
  let seen=0,added=0;
  for(const g of spaces){
   seen+=g.width;let adjustment=Math.trunc(seen*extra/total)-added;
   if(hinted)adjustment=roundUnits(adjustment);
   g.width+=adjustment;added+=adjustment;
  }
  return;
 }
 const text=chars.map(c=>c.text).join(''),offset=chars[0]?.start??0;
 const boundaries=new Set(cursorCharacters(text).chars.filter(c=>c.boundary).map(c=>c.byte+offset));
 const clusters:PangoGlyph[][]=[];
 for(const r of runs){
  for(let i=0;i<r.glyphs.length;){
   let j=i+1;while(j<r.glyphs.length&&r.glyphs[j].cluster===r.glyphs[i].cluster)j++;
   const gs=r.glyphs.slice(i,j);if(boundaries.has(gs[0].cluster)&&gs.some(g=>g.width))clusters.push(gs);
   i=j;
  }
 }
 if(clusters.length<2)return;
 let residual=0;
 for(const [i,gs] of clusters.entries()){
  let adjustment=Math.trunc(extra/(clusters.length-1))+residual;
  if(hinted){const old=adjustment;adjustment=roundUnits(adjustment);residual=old-adjustment;}
  let left=Math.trunc(adjustment/2);if((adjustment&1023)===0)left=roundUnits(left);
  const right=adjustment-left;
  if(i){gs[0].width+=left;gs[0].xOffset+=left;}
  if(i!==clusters.length-1)gs.at(-1)!.width+=right;
 }
}
