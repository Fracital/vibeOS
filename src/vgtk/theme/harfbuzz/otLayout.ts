// HarfBuzz 10.4.0 hb-ot-layout-common.hh: ScriptList, FeatureList,
// LookupList, Coverage and ClassDef tables for static OpenType layout.
import type {SfntReader} from '../freetype/ttload.js';
export function coverage(t:SfntReader,at:number,g:number):number{
 const f=t.u16(at),n=t.u16(at+2);let lo=0,hi=n;
 if(f===1){while(lo<hi){const m=(lo+hi)>>1,v=t.u16(at+4+2*m);if(v<g)lo=m+1;else hi=m;}return lo<n&&t.u16(at+4+2*lo)===g?lo:-1;}
 if(f===2){while(lo<hi){const m=(lo+hi)>>1,p=at+4+6*m,a=t.u16(p),b=t.u16(p+2);if(g<a)hi=m;else if(g>b)lo=m+1;else return t.u16(p+4)+g-a;}return -1;}
 throw Error('Unsupported OpenType coverage '+f);
}
export function glyphClass(t:SfntReader,at:number,g:number):number{
 if(!at)return 0;
 const f=t.u16(at);
 if(f===1){const i=g-t.u16(at+2);return i>=0&&i<t.u16(at+4)?t.u16(at+6+2*i):0;}
 if(f===2){let lo=0,hi=t.u16(at+2);while(lo<hi){const m=(lo+hi)>>1,p=at+4+6*m,a=t.u16(p),b=t.u16(p+2);if(g<a)hi=m;else if(g>b)lo=m+1;else return t.u16(p+4);}return 0;}
 throw Error('Unsupported OpenType ClassDef '+f);
}
export interface OtLookup {type:number;flags:number;subtables:number[];markSet:number}
export class OtLayout{
 private readonly scripts:number;private readonly features:number;private readonly lookups:number;
 constructor(readonly table:SfntReader){this.scripts=table.u16(4);this.features=table.u16(6);this.lookups=table.u16(8);}
 private findTag(at:number,tag:string):number{
  const t=this.table;for(let i=0;i<t.u16(at);i++){const p=at+2+6*i;if(t.tag(p)===tag)return at+t.u16(p+4);}return 0;
 }
 featureMap(script:string,languageTag?:string):Map<string,number[]>{
  const t=this.table,s=this.findTag(this.scripts,script)||this.findTag(this.scripts,'DFLT')||this.findTag(this.scripts,'dflt')||this.findTag(this.scripts,'latn');
  const out=new Map<string,number[]>();if(!s)return out;
  let l=0;if(languageTag)for(let i=0;i<t.u16(s+2);i++){const p=s+4+6*i;if(t.tag(p)===languageTag)l=s+t.u16(p+4);}
  if(!l&&t.u16(s))l=s+t.u16(s);if(!l)return out;
  const ids=Array.from({length:t.u16(l+4)},(_,i)=>t.u16(l+6+i*2));const req=t.u16(l+2);if(req!==65535)ids.unshift(req);
  for(const i of ids){const p=this.features+2+6*i,tag=t.tag(p),f=this.features+t.u16(p+4);const name=i===req?' RQD':tag;out.set(name,Array.from({length:t.u16(f+2)},(_,j)=>t.u16(f+4+2*j)));}
  return out;
 }
 lookup(index:number):OtLookup{
  const t=this.table,p=this.lookups+t.u16(this.lookups+2+2*index),type=t.u16(p),flags=t.u16(p+2),n=t.u16(p+4);
  return {type,flags,subtables:Array.from({length:n},(_,i)=>p+t.u16(p+6+2*i)),markSet:flags&16?t.u16(p+6+2*n):-1};
 }
}
