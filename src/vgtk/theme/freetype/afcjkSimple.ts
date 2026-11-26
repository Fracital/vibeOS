// FreeType 2.13.3 afranges.c: union of non-Hani autofit script ranges.
// Unassigned mapped glyphs use AF_STYLE_HANI_DFLT (afglobal.h).
// This implements only the one-stem LIGHT subset of afcjk.c.
import type {SfntFace} from './ttload.js';
import {TrueTypeCmap} from './ttcmap.js';
import {ttLoadGlyph,ttNominalScale,type FtOutline} from './ttgload.js';
import {afReload,afAlignWeak,TOUCH_Y,WEAK} from './afhints.js';
import {afLatinSegments} from './aflatin.js';
import {ftMulFix,ftDivFix} from './ftcalc.js';
const covered:readonly (readonly [number,number])[]=[
 [0x20,0x7f],
 [0xa0,0x6ff],
 [0x750,0x7ff],
 [0x8a0,0x93b],
 [0x93d,0x950],
 [0x953,0x963],
 [0x966,0x10cd],
 [0x10d0,0x10ff],
 [0x1200,0x167f],
 [0x1740,0x175f],
 [0x1780,0x194f],
 [0x19e0,0x19ff],
 [0x1ab0,0x1abe],
 [0x1b80,0x1bbf],
 [0x1c50,0x1ccf],
 [0x1d00,0x209c],
 [0x20a0,0x20cf],
 [0x2150,0x218f],
 [0x2c00,0x2d2d],
 [0x2d30,0x2e7f],
 [0x302a,0x302f],
 [0x3190,0x319f],
 [0xa4d0,0xa6ff],
 [0xa720,0xa82f],
 [0xa880,0xa92f],
 [0xa9e0,0xa9ff],
 [0xaa60,0xaadf],
 [0xab00,0xabbf],
 [0xfb00,0xfb06],
 [0xfb13,0xfb17],
 [0xfb1d,0xfdff],
 [0xfe70,0xfeff],
 [0x102a0,0x102df],
 [0x10330,0x1034f],
 [0x10400,0x104ff],
 [0x10800,0x1083f],
 [0x10b00,0x10b3f],
 [0x10c00,0x10c4f],
 [0x10d00,0x10d3f],
 [0x11100,0x1114f],
 [0x11660,0x1167f],
 [0x16800,0x16a3f],
 [0x16e40,0x16e9f],
 [0x1d400,0x1d7ff],
 [0x1d944,0x1e95f],
 [0x1ee00,0x1eeff],
];
const fallback=new WeakMap<SfntFace,Set<number>>();
function fallbackGlyphs(face:SfntFace):Set<number>{
 let result=fallback.get(face);if(result)return result;
 const assigned=new Set<number>(),mapped=new Set<number>();
 for(const [cp,id] of new TrueTypeCmap(face).entries()){
  mapped.add(id);if(covered.some(([a,b])=>a<=cp&&cp<=b))assigned.add(id);
 }
 result=new Set([...mapped].filter(id=>!assigned.has(id)));fallback.set(face,result);return result;
}
// af_hint_normal_stem, LIGHT mode without stem-width adjustment.
function lightStemDelta(left:number,right:number,round:boolean):number{
 const threshold=64-(round?15:Math.trunc(15/3)),len=right-left;
 let d1=left&63,d2=right&63,u1=64-d1,u2=64-d2,delta=0;
 if(!d1||!d2)return 0;
 if(len<=threshold){if(d2<len)delta=u1<=d2?u1:-d2;}
 else{
  if(d1>=threshold||u1>=threshold||d2>=threshold||u2>=threshold)return 0;
  let offset=len&63;
  if(offset<32){if(u1<=offset||d2<=offset)return 0;}
  else offset=64-threshold;
  d1=threshold-u1;u1-=offset;u2=threshold-d2;d2-=offset;
  if(d1<=u1)u1=-d1;if(d2<=u2)u2=-d2;
  delta=Math.abs(u1)<=Math.abs(u2)?u1:u2;
 }
 return Math.max(-14,Math.min(14,delta));
}
export function afCjkSimpleLight(face:SfntFace,glyph:number,size26:number):FtOutline|undefined{
 if(!fallbackGlyphs(face).has(glyph))return;
 const design=ttLoadGlyph(face,glyph),scale=ttNominalScale(face,size26);
 if(!design.points.length||design.contours.length!==1)return;
 // CJK uses Latin segment detection on each axis. This subset has no
 // horizontal features and exactly two opposed vertical segments.
 const vertical=afLatinSegments(afReload(design,scale,scale,face.unitsPerEm));
 if(vertical.length)return;
 const swapped={...design,points:design.points.map(p=>({...p,x:p.y,y:p.x}))};
 const h=afReload(swapped,scale,scale,face.unitsPerEm),segs=afLatinSegments(h).sort((a,b)=>a.pos-b.pos);
 if(segs.length!==2)return;
 const [a,b]=segs;
 if(a.dir+b.dir!==0||a.pos===b.pos||Math.min(a.max,b.max)-Math.max(a.min,b.min)<Math.max(1,Math.trunc(8*face.unitsPerEm/2048)))return;
 // CJK round criterion: no successive on-curve points on the segment.
 const round=(s:typeof a)=>{for(let i=s.first;i!==s.last;i=h.points[i].next)if(!(h.points[i].flags&3)&&!(h.points[h.points[i].next].flags&3))return false;return true;};
 const left=ftMulFix(a.pos,scale),right=ftMulFix(b.pos,scale),delta=lightStemDelta(left,right,round(a)&&round(b));
 // af_cjk_align_edge_points shifts segment points, then the generic
 // strong-point interpolation uses design-space positions and FT_DivFix.
 for(const seg of segs)for(let i=seg.first;;i=h.points[i].next){
  h.points[i].y+=delta;h.points[i].flags|=TOUCH_Y;if(i===seg.last)break;
 }
 const edgeScale=ftDivFix(right-left,b.pos-a.pos);
 for(const pt of h.points){
  if(pt.flags&(TOUCH_Y|WEAK))continue;
  pt.y=pt.fy<=a.pos||pt.fy>=b.pos?pt.oy+delta:left+delta+ftMulFix(pt.fy-a.pos,edgeScale);
  pt.flags|=TOUCH_Y;
 }
 afAlignWeak(h);
 const o=ttLoadGlyph(face,glyph,scale);
 return {...o,points:o.points.map((p,i)=>({...p,x:h.points[i].y})),advance:(o.advance+32)&-64,flags:0};
}
