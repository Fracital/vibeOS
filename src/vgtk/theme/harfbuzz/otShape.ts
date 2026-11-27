// HarfBuzz 10.4.0 hb-ot-shape.cc, hb-ot-layout-gsub-table.hh,
// hb-ot-layout-gpos-table.hh. Horizontal static OpenType buffer.
import {SfntFace,SfntReader} from '../freetype/ttload.js';
import {TrueTypeCmap} from '../freetype/ttcmap.js';
import {ttFaceGetMetrics} from '../freetype/ttmtx.js';
import {modifiedCombiningClass} from './combiningClass.js';
import {joiningType} from './arabicJoining.js';
import {coverage,glyphClass,OtLayout,type OtLookup} from './otLayout.js';
export interface HbGlyph {id:number;cluster:number;xAdvance:number;yAdvance:number;xOffset:number;yOffset:number}
interface BufferGlyph extends HbGlyph {cp:number;joining?:string;ligComponent?:number;attach?:BufferGlyph}
export interface HbShapeOptions {scale:number;script:string;language?:string;rtl?:boolean;letterSpacing?:number}
const encoder=new TextEncoder();
const mark=(cp:number)=>/\p{Mark}/u.test(String.fromCodePoint(cp));
const langTag=(s:string|undefined)=>({tr:'TRK ',az:'AZE ',sr:'SRB ',mk:'MKD ',ar:'ARA ',he:'IWR '} as Record<string,string>)[(s??'').split('-')[0]];
const round=(n:number)=>Math.floor(n+0.5);
const roundf=(n:number)=>n<0?-Math.floor(-n+0.5):Math.floor(n+0.5);
const f=Math.fround;
// hb-ot-shaper-arabic.cc state machine: previous action, current action, next state.
const N="",I="isol",F="fina",F2="fin2",F3="fin3",M="medi",M2="med2",T="init";
const states:[string,string,number][][]=[
 [[N,N,0],[N,I,2],[N,I,1],[N,I,2],[N,I,1],[N,I,6]],
 [[N,N,0],[N,I,2],[N,I,1],[N,I,2],[N,F2,5],[N,I,6]],
 [[N,N,0],[N,I,2],[T,F,1],[T,F,3],[T,F,4],[T,F,6]],
 [[N,N,0],[N,I,2],[M,F,1],[M,F,3],[M,F,4],[M,F,6]],
 [[N,N,0],[N,I,2],[M2,I,1],[M2,I,2],[M2,F2,5],[M2,I,6]],
 [[N,N,0],[N,I,2],[I,I,1],[I,I,2],[I,F2,5],[I,I,6]],
 [[N,N,0],[N,I,2],[N,I,1],[N,I,2],[N,F3,5],[N,I,6]],
];
function arabicJoin(b:BufferGlyph[]){let state=0,prev=-1;for(let i=0;i<b.length;i++){const type=joiningType(b[i].cp);if(type===7)continue;const [pa,ca,s]=states[state][type];if(pa&&prev>=0)b[prev].joining=pa;b[i].joining=ca;state=s;prev=i;}}
export class OpenTypeShaper{
 readonly cmap:TrueTypeCmap;readonly gsub?:OtLayout;readonly gpos?:OtLayout;readonly gdef?:SfntReader;
 constructor(readonly face:SfntFace){this.cmap=new TrueTypeCmap(face);const s=face.tables.get('GSUB'),p=face.tables.get('GPOS');if(s)this.gsub=new OtLayout(s);if(p)this.gpos=new OtLayout(p);this.gdef=face.tables.get('GDEF');}
 private klass(g:number){return this.gdef?glyphClass(this.gdef,this.gdef.u16(4),g):0;}
 private ignored(g:BufferGlyph,l:OtLookup){
  const k=this.klass(g.id);
  if(k===1&&l.flags&2||k===2&&l.flags&4||k===3&&l.flags&8)return true;
  if(k===3&&l.flags&0xff00&&this.gdef&&glyphClass(this.gdef,this.gdef.u16(10),g.id)!==(l.flags>>>8))return true;
  if(k===3&&l.flags&16&&this.gdef){const p=this.gdef.u16(12);if(p&&coverage(this.gdef,p+this.gdef.u32(p+4+4*l.markSet),g.id)<0)return true;}
  return false;
 }
 private next(b:BufferGlyph[],i:number,l:OtLookup,dir=1){do{i+=dir;}while(i>=0&&i<b.length&&this.ignored(b[i],l));return i;}
 private sub(b:BufferGlyph[],i:number,index:number,depth=0):boolean{
  if(!this.gsub||depth>16||!b[i])return false;
  const l=this.gsub.lookup(index),t=this.gsub.table;if(this.ignored(b[i],l))return false;
  for(const p of l.subtables){
   const f=t.u16(p);
   if(l.type===1){const c=coverage(t,p+t.u16(p+2),b[i].id);if(c<0)continue;b[i].id=f===1?(b[i].id+t.i16(p+4))&65535:t.u16(p+6+2*c);return true;}
   if(l.type===4&&f===1){
    const c=coverage(t,p+t.u16(p+2),b[i].id);if(c<0)continue;
    const set=p+t.u16(p+6+2*c);
    for(let j=0;j<t.u16(set);j++){
     const a=set+t.u16(set+2+2*j),count=t.u16(a+2),positions=[i];let k=i,ok=true;
     for(let q=1;q<count;q++){k=this.next(b,k,l);if(!b[k]||b[k].id!==t.u16(a+2+2*q)){ok=false;break;}positions.push(k);}
     if(!ok)continue;
     const cl=Math.min(...b.slice(i,k+1).map(g=>g.cluster));b[i].id=t.u16(a);b[i].cluster=cl;
     for(let q=i+1;q<=k;q++)if(!positions.includes(q)){b[q].cluster=cl;b[q].ligComponent=positions.filter(x=>x<q).length;}
     for(let q=positions.length-1;q>0;q--)b.splice(positions[q],1);
     return true;
    }
    continue;
   }
   if(l.type===6){
    // Chaining format 3 matches coverage arrays in logical buffer order.
    if(f===3){
     let at=p+2;const back=t.u16(at);at+=2;let k=i,ok=true;
     for(let j=0;j<back;j++){k=this.next(b,k,l,-1);if(!b[k]||coverage(t,p+t.u16(at+2*j),b[k].id)<0)ok=false;}at+=2*back;
     const n=t.u16(at);at+=2;const positions:number[]=[];k=i;
     for(let j=0;j<n;j++){if(!b[k]||coverage(t,p+t.u16(at+2*j),b[k].id)<0)ok=false;positions.push(k);if(j+1<n)k=this.next(b,k,l);}at+=2*n;
     const look=t.u16(at);at+=2;for(let j=0;j<look;j++){k=this.next(b,k,l);if(!b[k]||coverage(t,p+t.u16(at+2*j),b[k].id)<0)ok=false;}at+=2*look;
     if(!ok)continue;
     const records=t.u16(at);at+=2;for(let j=0;j<records;j++)this.sub(b,positions[t.u16(at+4*j)],t.u16(at+4*j+2),depth+1);
     return true;
    }
    if(f===2){
     if(coverage(t,p+t.u16(p+2),b[i].id)<0)continue;
     const back=p+t.u16(p+4),input=p+t.u16(p+6),look=p+t.u16(p+8),cls=glyphClass(t,input,b[i].id);if(cls>=t.u16(p+10))continue;
     const off=t.u16(p+12+2*cls);if(!off)continue;const set=p+off;
     for(let j=0;j<t.u16(set);j++){
      let at=set+t.u16(set+2+2*j),n=t.u16(at),k=i,ok=true;at+=2;
      for(let q=0;q<n;q++){k=this.next(b,k,l,-1);if(!b[k]||glyphClass(t,back,b[k].id)!==t.u16(at+2*q))ok=false;}at+=2*n;
      n=t.u16(at);at+=2;k=i;const positions=[i];for(let q=1;q<n;q++){k=this.next(b,k,l);if(!b[k]||glyphClass(t,input,b[k].id)!==t.u16(at+2*(q-1)))ok=false;positions.push(k);}at+=2*(n-1);
      n=t.u16(at);at+=2;for(let q=0;q<n;q++){k=this.next(b,k,l);if(!b[k]||glyphClass(t,look,b[k].id)!==t.u16(at+2*q))ok=false;}at+=2*n;if(!ok)continue;
      n=t.u16(at);at+=2;for(let q=0;q<n;q++)this.sub(b,positions[t.u16(at+4*q)],t.u16(at+4*q+2),depth+1);return true;
     }
     continue;
    }
   }
   throw Error('Unsupported active GSUB lookup '+l.type+'/'+f);
  }
  return false;
 }
 private value(t:SfntReader,at:number,format:number,g:BufferGlyph,scale:number){
  for(let i=0;i<16;i++)if(format&(1<<i)){const v=t.i16(at);at+=2;if(i===0)g.xOffset+=round(v*scale);else if(i===1)g.yOffset+=round(v*scale);else if(i===2)g.xAdvance+=round(v*scale);else if(i===3)g.yAdvance+=round(v*scale);}
  return at;
 }
 private position(b:BufferGlyph[],i:number,index:number,scale:number):boolean{
  if(!this.gpos)return false;const l=this.gpos.lookup(index),t=this.gpos.table;if(this.ignored(b[i],l))return false;
  for(const p of l.subtables){
   const f=t.u16(p),c=coverage(t,p+t.u16(p+2),b[i].id);if(c<0)continue;
   if(l.type===1){const fmt=t.u16(p+4),len=2*fmt.toString(2).replace(/0/g,'').length;this.value(t,f===1?p+6:p+8+c*len,fmt,b[i],scale);return true;}
   if(l.type===2){
    const j=this.next(b,i,l);if(!b[j])continue;const a=t.u16(p+4),d=t.u16(p+6),len=2*(a.toString(2).replace(/0/g,'').length+d.toString(2).replace(/0/g,'').length);
    let at=0;
    if(f===1){const set=p+t.u16(p+10+2*c);for(let k=0;k<t.u16(set);k++){const v=set+2+k*(2+len);if(t.u16(v)===b[j].id){at=v+2;break;}}}
    else if(f===2){const ca=glyphClass(t,p+t.u16(p+8),b[i].id),cb=glyphClass(t,p+t.u16(p+10),b[j].id);at=p+16+(ca*t.u16(p+14)+cb)*len;}
    if(!at)continue;at=this.value(t,at,a,b[i],scale);this.value(t,at,d,b[j],scale);return true;
   }
   if(l.type===4||l.type===5||l.type===6){
    const markArray=p+t.u16(p+8),baseArray=p+t.u16(p+10),classes=t.u16(p+6),markRec=markArray+2+4*c,cls=t.u16(markRec),ma=markArray+t.u16(markRec+2);
    let j=i-1;
    if(l.type!==6)while(j>=0&&this.klass(b[j].id)===3)j--;
    else while(j>=0&&this.ignored(b[j],l))j--;
    if(j<0)continue;
    const bc=coverage(t,p+t.u16(p+4),b[j].id);if(bc<0)continue;
    let ba=0;
    if(l.type===5){const lig=baseArray+t.u16(baseArray+2+2*bc),n=t.u16(lig),component=Math.min(n-1,Math.max(0,(b[i].ligComponent??n)-1));const off=t.u16(lig+2+2*(component*classes+cls));if(off)ba=lig+off;}
    else {const off=t.u16(baseArray+2+2*(bc*classes+cls));if(off)ba=baseArray+off;}
    if(!ba)continue;
    const mul=(v:number)=>Math.fround(v*Math.fround(scale));
    b[i].xOffset=roundf(Math.fround(mul(t.i16(ba+2))-mul(t.i16(ma+2))));
    b[i].yOffset=roundf(Math.fround(mul(t.i16(ba+4))-mul(t.i16(ma+4))));
    b[i].attach=b[j];
    return true;
   }
   throw Error('Unsupported active GPOS lookup '+l.type+'/'+f);
  }
  return false;
 }
 shape(text:string,o:HbShapeOptions):HbGlyph[]{
  const b:BufferGlyph[]=[];let offset=0;const scale=o.scale/this.face.unitsPerEm;
  for(const c of text){const cp=c.codePointAt(0)!;b.push({id:0,cp,cluster:offset,xAdvance:0,yAdvance:0,xOffset:0,yOffset:0});offset+=encoder.encode(c).length;}
  // hb-ot-shape-normalize: stable mark reordering and composition.
  // Merge displaced byte clusters just like MONOTONE_CHARACTERS.
  const merge=(start:number,end:number)=>{
   const cl=Math.min(...b.slice(start,end).map(g=>g.cluster));
   if(cl!==b[end-1].cluster)while(end<b.length&&b[end-1].cluster===b[end].cluster)end++;
   if(cl!==b[start].cluster)while(start>0&&b[start-1].cluster===b[start].cluster)start--;
   for(let j=start;j<end;j++)b[j].cluster=cl;
  };
  for(let start=0;start<b.length;){
   if(!modifiedCombiningClass(b[start].cp)){start++;continue;}
   let end=start+1;while(end<b.length&&modifiedCombiningClass(b[end].cp))end++;
   if(end-start<=32)for(let i=start+1;i<end;i++){
    const cc=modifiedCombiningClass(b[i].cp);let j=i;
    while(j>start&&modifiedCombiningClass(b[j-1].cp)>cc)j--;
    if(j!==i){merge(j,i+1);b.splice(j,0,b.splice(i,1)[0]);}
   }
   start=end;
  }
  let starter=0;
  for(let i=1;i<b.length;i++){
   const c=b[i],cc=modifiedCombiningClass(c.cp);
   if(mark(c.cp)&&(starter===i-1||modifiedCombiningClass(b[i-1].cp)<cc)){
    const a=b[starter],s=String.fromCodePoint(a.cp,c.cp).normalize('NFC');
    if([...s].length===1&&this.cmap.charIndex(s.codePointAt(0)!)){
     merge(starter,i+1);a.cp=s.codePointAt(0)!;b.splice(i--,1);continue;
    }
   }
   if(!cc)starter=i;
  }
  for(const g of b)g.id=this.cmap.charIndex(g.cp);
  const script=o.script.toLowerCase().padEnd(4,' '),tag=langTag(o.language);
  const features=this.gsub?.featureMap(script,tag)??new Map<string,number[]>();
  const apply=(names:string[])=>{const ids=[...new Set(names.flatMap(k=>features.get(k)??[]))].sort((a,b)=>a-b);for(const id of ids)for(let i=0;i<b.length;i++)this.sub(b,i,id);};
  if(script==='arab')arabicJoin(b);
  apply([' RQD','ccmp','locl']);
  if(script==='arab')for(const feature of ['isol','fina','fin2','fin3','medi','med2','init'])
   for(const id of features.get(feature)??[])for(let i=0;i<b.length;i++)if(b[i].joining===feature)this.sub(b,i,id);
  apply(['rlig']);apply(o.letterSpacing?['calt']:['liga','clig','calt']);
  for(const g of b)g.xAdvance=script==='arab'&&this.klass(g.id)===3?0:round(ttFaceGetMetrics(this.face,g.id).advance*scale);
  const pf=this.gpos?.featureMap(script,tag)??new Map<string,number[]>();
  for(const id of [...new Set(['kern','mark','mkmk','curs','dist'].flatMap(k=>pf.get(k)??[]))].sort((a,b)=>a-b))for(let i=0;i<b.length;i++)this.position(b,i,id,scale);
  for(const g of b)if(g.attach){
   const i=b.indexOf(g),j=b.indexOf(g.attach);
   g.xOffset+=g.attach.xOffset;g.yOffset+=g.attach.yOffset;
   if(o.rtl){for(let k=j+1;k<=i;k++)g.xOffset+=b[k].xAdvance;}
   else{for(let k=j;k<i;k++)g.xOffset-=b[k].xAdvance;}
  }
  if(o.rtl)b.reverse();
  return b.map(({id,cluster,xAdvance,yAdvance,xOffset,yOffset})=>({id,cluster,xAdvance,yAdvance,xOffset,yOffset}));
 }
}
