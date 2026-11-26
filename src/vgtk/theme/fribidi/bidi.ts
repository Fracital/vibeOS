// FriBidi 1.0.16 / Unicode 16: paragraph embedding levels (UAX #9).
import {bidiType,bidiBracket,type BidiType} from './tables.js';
type Dir=0|1;
const directional=(n:number):BidiType=>n&1?'RTL':'LTR';
const isolate=(t:BidiType)=>t==='LRI'||t==='RLI'||t==='FSI';
const removed=(t:BidiType)=>t==='BN'||t==='LRE'||t==='RLE'||t==='LRO'||t==='RLO'||t==='PDF';
const strong=(t:BidiType):BidiType=>t==='EN'||t==='AN'||t==='AL'?'RTL':t;
const neutral=(t:BidiType)=>t==='ON'||t==='WS'||t==='BS'||t==='SS'||isolate(t)||t==='PDI';
function firstStrong(t:readonly BidiType[],start=0,end=t.length):Dir|undefined{
 let depth=0;for(let i=start;i<end;i++){const c=t[i];if(isolate(c)){depth++;continue;}if(c==='PDI'){if(!depth)break;depth--;continue;}if(depth)continue;if(c==='LTR')return 0;if(c==='RTL'||c==='AL')return 1;}return undefined;
}
export interface BidiParagraph {base:Dir;levels:number[];types:BidiType[]}
export function paragraphLevels(codepoints:readonly number[],baseDirection:Dir|'auto'='auto',fallback:Dir=0):BidiParagraph{
 const original=codepoints.map(bidiType),types=[...original],base=baseDirection==='auto'?firstStrong(types)??fallback:baseDirection;
 const levels=types.map(()=>base as number),matching=new Map<number,number>(),isolates:number[]=[];
 for(let i=0;i<types.length;i++){if(isolate(types[i]))isolates.push(i);else if(types[i]==='PDI'&&isolates.length)matching.set(isolates.pop()!,i);}
 const stack:{level:number;override:BidiType|null;isolate:boolean}[]=[{level:base,override:null,isolate:false}];
 let overflowIsolate=0,overflowEmbedding=0,validIsolate=0;
 for(let i=0;i<types.length;i++){
  const t=types[i],s=stack.at(-1)!;levels[i]=s.level;
  if(t==='RLE'||t==='LRE'||t==='RLO'||t==='LRO'||isolate(t)){
   const right=t==='RLE'||t==='RLO'||t==='RLI'||t==='FSI'&&firstStrong(original,i+1,matching.get(i)??types.length)===1;
   const next=right?(s.level+1)|1:(s.level+2)&~1;
   if(isolate(t)&&s.override)types[i]=s.override;
   if(!overflowIsolate&&!overflowEmbedding&&next<=125){stack.push({level:next,override:t==='LRO'?'LTR':t==='RLO'?'RTL':null,isolate:isolate(t)});if(isolate(t))validIsolate++;}
   else if(isolate(t))overflowIsolate++;else if(!overflowIsolate)overflowEmbedding++;
  }else if(t==='PDI'){
   if(overflowIsolate)overflowIsolate--;else if(validIsolate){overflowEmbedding=0;while(!stack.at(-1)!.isolate)stack.pop();stack.pop();validIsolate--;}
   levels[i]=stack.at(-1)!.level;if(stack.at(-1)!.override)types[i]=stack.at(-1)!.override!;
  }else if(t==='PDF'){if(!overflowIsolate){if(overflowEmbedding)overflowEmbedding--;else if(stack.length>1&&!s.isolate)stack.pop();}}
  else if(t==='BS')levels[i]=base;
  else if(t!=='BN'&&s.override)types[i]=s.override;
 }
 // X9 and X10: maximal same-level runs; link isolate initiators to PDI.
 const explicitLevels=[...levels];
 const active=original.map((_,i)=>i).filter(i=>!removed(original[i]));
 const runs:number[][]=[];for(const i of active){const r=runs.at(-1);if(r&&levels[r[0]]===levels[i])r.push(i);else runs.push([i]);}
 const runOf=new Map<number,number>();runs.forEach((r,j)=>r.forEach(i=>runOf.set(i,j)));
 const succ=new Map<number,number>(),pred=new Set<number>();
 runs.forEach((r,j)=>{const last=r.at(-1)!,end=matching.get(last);if(end!==undefined&&runOf.has(end)){const k=runOf.get(end)!;if(k!==j){succ.set(j,k);pred.add(k);}}});
 for(let r=0;r<runs.length;r++){
  if(pred.has(r))continue;const seq=[...runs[r]];let k=r;while(succ.has(k)){k=succ.get(k)!;seq.push(...runs[k]);}
  const first=seq[0],last=seq.at(-1)!,level=levels[first],a=active.indexOf(first),b=active.indexOf(last);
  const sos=directional(Math.max(level,a>0?explicitLevels[active[a-1]]:base)),eos=directional(Math.max(level,b+1<active.length&&!isolate(original[last])?explicitLevels[active[b+1]]:base));
  let prev:BidiType=sos;
  // W1.
  for(const i of seq){if(types[i]==='NSM')types[i]=isolate(prev)||prev==='PDI'?'ON':prev;prev=types[i];}
  // W2 and W3.
  let lastStrong=sos;for(const i of seq){const t=types[i];if(t==='EN'&&lastStrong==='AL')types[i]='AN';if(t==='LTR'||t==='RTL'||t==='AL')lastStrong=t;if(t==='AL')types[i]='RTL';}
  // W4.
  for(let j=1;j+1<seq.length;j++){const i=seq[j],a=types[seq[j-1]],b=types[seq[j+1]];if(a===b&&(types[i]==='ES'&&a==='EN'||types[i]==='CS'&&(a==='EN'||a==='AN')))types[i]=a;}
  // W5.
  for(let j=0;j<seq.length;){if(types[seq[j]]!=='ET'){j++;continue;}let e=j+1;while(e<seq.length&&types[seq[e]]==='ET')e++;if(j&&types[seq[j-1]]==='EN'||e<seq.length&&types[seq[e]]==='EN')for(let q=j;q<e;q++)types[seq[q]]='EN';j=e;}
  // W6, W7.
  lastStrong=sos;for(const i of seq){let t=types[i];if(t==='ES'||t==='ET'||t==='CS')types[i]=t='ON';if(t==='LTR'||t==='RTL')lastStrong=t;if(t==='EN'&&lastStrong==='LTR')types[i]='LTR';}
  // N0: identify bracket pairs in opening order, maximum stack depth 63.
  const opens:{index:number;id:number}[]=[],pairs:{open:number;close:number}[]=[];
  for(let j=0;j<seq.length;j++){const i=seq[j],bt=types[i]==='ON'?bidiBracket(codepoints[i]):0;if(!bt)continue;if(bt>=0x80000000){if(opens.length===63)break;opens.push({index:j,id:bt&0x7fffffff});}else{for(let q=opens.length-1;q>=0;q--)if(opens[q].id===bt){pairs.push({open:opens[q].index,close:j});opens.length=q;break;}}}
  const embedding=directional(level),opposite=directional(level+1);
  for(const {open,close} of pairs.sort((a,b)=>a.open-b.open)){let hasEmbedding=false,hasOpposite=false;for(let j=open+1;j<close;j++){const t=strong(types[seq[j]]);hasEmbedding||=t===embedding;hasOpposite||=t===opposite;}let resolved:BidiType|undefined;
   if(hasEmbedding)resolved=embedding;else if(hasOpposite){let before=sos;for(let j=open-1;j>=0;j--){const t=strong(types[seq[j]]);if(t==='LTR'||t==='RTL'){before=t;break;}}resolved=before===opposite?opposite:embedding;}
   if(resolved){types[seq[open]]=types[seq[close]]=resolved;for(const j of [open,close])for(let q=j+1;q<seq.length&&original[seq[q]]==='NSM';q++)types[seq[q]]=resolved;}
  }
  // N1/N2.
  for(let j=0;j<seq.length;){if(!neutral(types[seq[j]])){j++;continue;}let e=j+1;while(e<seq.length&&neutral(types[seq[e]]))e++;const a=strong(j?types[seq[j-1]]:sos),b=strong(e<seq.length?types[seq[e]]:eos),t=a===b?a:embedding;for(let q=j;q<e;q++)types[seq[q]]=t;j=e;}
  // I1/I2.
  for(const i of seq){const t=types[i];if(level&1){if(t==='LTR'||t==='EN'||t==='AN')levels[i]++;}else if(t==='RTL')levels[i]++;else if(t==='EN'||t==='AN')levels[i]+=2;}
 }
 // FriBidi restores X9 characters with the preceding level.
 let prior:number=base;for(let i=0;i<levels.length;i++){if(removed(original[i]))levels[i]=prior;else prior=levels[i];}
 // L1: separators and trailing spaces/isolates/format controls.
 const ws=(t:BidiType)=>t==='WS'||isolate(t)||t==='PDI'||removed(t);
 for(let i=0;i<levels.length;i++)if(original[i]==='BS'||original[i]==='SS'){levels[i]=base;for(let j=i-1;j>=0&&ws(original[j]);j--)levels[j]=base;}
 for(let j=levels.length-1;j>=0&&ws(original[j]);j--)levels[j]=base;
 return {base,levels,types};
}
export function visualOrder<T>(items:readonly T[],levels:readonly number[]):T[]{
 if(items.length!==levels.length)throw Error('Bidi item and level count mismatch');
 const order=items.map((v,i)=>({v,level:levels[i]})),odd=levels.filter(l=>l&1);
 if(!odd.length)return [...items];const low=Math.min(...odd),high=Math.max(...levels);
 for(let l=high;l>=low;l--)for(let i=0;i<order.length;){if(order[i].level<l){i++;continue;}let e=i+1;while(e<order.length&&order[e].level>=l)e++;order.splice(i,e-i,...order.slice(i,e).reverse());i=e;}
 return order.map(o=>o.v);
}
