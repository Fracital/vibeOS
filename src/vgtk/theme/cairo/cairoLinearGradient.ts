// Cairo 1.18.7 cairo-image-source.c; Pixman 0.44.2 pixman-linear-gradient.c
// and pixman-gradient-walker.c. Copyright 2000 SuSE, Inc., Keith Packard;
// 2005 Lars Knoll & Zack Rusin, Trolltech; 2007 Red Hat, Inc.
// MIT, see COPYING-pixman. Preserve native binary32 walker arithmetic.
import {cairoColorDoubleToShort} from './cairoColor';
import {fixed16,patternMatrix} from './cairoImagePattern';
import type {CairoMatrix} from './cairoPathFixed';
import type {CompositeSource,SolidRgba} from './cairoImageComposite';
import type {CoverageBounds} from './cairoRectangularScanConverter';

export type GradientExtend='none'|'repeat'|'reflect'|'pad';
export interface GradientStop{offset:number;rgba:SolidRgba}
type Stop={x:number;c:readonly number[]};
const f=Math.fround,add=(a:number,b:number)=>f(a+b),sub=(a:number,b:number)=>f(a-b),mul=(a:number,b:number)=>f(a*b),div=(a:number,b:number)=>f(a/b);
const clamp=(v:number)=>Math.max(0,Math.min(1,v));
const fixedMin=-2147483648,fixedMax=2147483647;

// pixman_gradient_walker_reset: stops are straight UN16, not
// premultiplied. Interpolate straight channels, multiply by alpha at fetch.
function walker(stops:readonly Stop[],extend:GradientExtend){
 const first=stops[0],last=stops[stops.length-1],black=[0,0,0,0];
 const list:Stop[]=[
  extend==='repeat'?{x:last.x-65536,c:last.c}:extend==='reflect'?{x:-first.x,c:first.c}:{x:fixedMin,c:extend==='pad'?first.c:black},
  ...stops,
  extend==='repeat'?{x:first.x+65536,c:first.c}:extend==='reflect'?{x:131072-last.x,c:last.c}:{x:fixedMax,c:extend==='pad'?last.c:black}
 ];
 let leftX=0,rightX=0,slopes:number[]=[],intercepts:number[]=[];
 function reset(pos:number){
  let x=extend==='repeat'||extend==='reflect'?pos&65535:pos;
  const reflect=extend==='reflect'&&!!(pos&65536);
  if(reflect)x=65536-x;
  let n=1;while(n<list.length-1&&x>=list[n].x)n++;
  let l=list[n-1],r=list[n];
  leftX=l.x;rightX=r.x;
  if(reflect){
   [l,r]=[r,l];[leftX,rightX]=[65536-rightX,65536-leftX];x=65536-x;
  }
  if(extend==='repeat'||extend==='reflect'){leftX+=pos-x;rightX+=pos-x;}
  const lc=extend==='none'&&n===list.length-1?r.c:l.c,rc=extend==='none'&&n===1?l.c:r.c;
  const lx=mul(f(leftX),f(1/65536)),rx=mul(f(rightX),f(1/65536)),width=sub(rx,lx);
  slopes=[];intercepts=[];
  for(let i=0;i<4;i++){
   const a=mul(lc[i],f(1/257)),b=mul(rc[i],f(1/257));
   if(Math.abs(width)<2**-126||leftX===fixedMin||rightX===fixedMax){
    slopes.push(0);intercepts.push(div(add(a,b),510));
   }else{
    const inv=div(1,width);
    slopes.push(mul(mul(sub(b,a),inv),f(1/255)));
    intercepts.push(mul(mul(sub(mul(a,rx),mul(b,lx)),inv),f(1/255)));
   }
  }
 }
 return (pos:number,narrow:boolean):number[]=>{
  if(!slopes.length||pos<leftX||pos>=rightX)reset(pos);
  const y=mul(f(pos),f(1/65536)),value=(i:number)=>add(mul(slopes[i],y),intercepts[i]);
  const a=narrow?mul(255,value(0)):value(0);
  return [a,mul(a,value(1)),mul(a,value(2)),mul(a,value(3))];
 };
}

// Affine scanline fetch; a fixed transform samples at pixel centers.
// Native t and each subsequent increment truncate independently.
export function linearGradientSource(
 p1:readonly [number,number],p2:readonly [number,number],stops:readonly GradientStop[],
 matrix:CairoMatrix,bounds:CoverageBounds,extend:GradientExtend='pad'
):CompositeSource{
 if(!stops.length||![...p1,...p2,...Object.values(matrix)].every(Number.isFinite))throw Error('Invalid linear gradient');
 const values=stops.map(s=>{
  if(!Number.isFinite(s.offset)||s.rgba.length!==4||!s.rgba.every(Number.isFinite))throw Error('Invalid gradient stop');
  const [r,g,b,a]=s.rgba.map(v=>cairoColorDoubleToShort(clamp(v)));
  return {x:fixed16(clamp(s.offset)),c:[a,r,g,b]};
 }).sort((a,b)=>a.x-b.x);
 // Fit the pattern into Pixman's coordinate range as cairo-pattern.c does.
 const dim=Math.max(...[...p1,...p2,p2[0]-p1[0],p2[1]-p1[1],...Object.values(matrix)].map(Math.abs));
 const k=dim>16383?16383/dim:1;
 const a=[fixed16(p1[0]*k),fixed16(p1[1]*k)],b=[fixed16(p2[0]*k),fixed16(p2[1]*k)];
 const m=Object.fromEntries(Object.entries(matrix).map(([key,v])=>[key,v*k])) as unknown as CairoMatrix;
 const {matrix:fm,ix,iy}=patternMatrix(m,bounds);
 const dx=b[0]-a[0],dy=b[1]-a[1],length=dx*dx+dy*dy,den=length?65536/length:0;
 const inc=(dx*fm.xx+dy*fm.yx)*den,constant=dx*a[0]+dy*a[1];
 const getPosition=(index:number)=>{
  const row=Math.floor(index/bounds.width),col=index-row*bounds.width;
  const x=bounds.x+ix,y=bounds.y+iy+row;
  const vx=fm.xx*x+fm.xy*y+fm.x0+Math.floor((fm.xx+fm.xy+1)/2);
  const vy=fm.yx*x+fm.yy*y+fm.y0+Math.floor((fm.yx+fm.yy+1)/2);
  const t=Math.trunc((dx*vx+dy*vy-constant)*den);
  return t+Math.trunc(col*inc);
 };
 const narrow=walker(values,extend),wide=walker(values,extend);
 return {
  word(index:number){
   const [a,r,g,b]=narrow(getPosition(index),true).map(v=>Math.trunc(add(v,.5))&255);
   return ((a<<24)|(r<<16)|(g<<8)|b)>>>0;
  },
  floats:index=>wide(getPosition(index),false),
 };
}
