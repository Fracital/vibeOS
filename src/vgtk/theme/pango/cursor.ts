// Pango 1.56.4 pango-layout.c / glyphstring.c: raw strong/weak cursor
// positions at UTF-8 byte boundaries. The five guest faces have no GDEF
// ligature caret entries, so the native proportional fallback applies.
import type {TextRectangle} from '../textRasterizer.js';
import type {PangoLayout,PangoLine,PangoRun} from './layout.js';
export interface PangoCursorPositions {strong:TextRectangle;weak:TextRectangle}
const encoder=new TextEncoder();
type Character={byte:number;cp:number;value:string;boundary:boolean};
const isExtend=(v:string)=>/\p{Grapheme_Extend}/u.test(v);
const isSpacing=(v:string)=>/\p{Mc}/u.test(v);
const pict=(v:string)=>/\p{Extended_Pictographic}/u.test(v);
const regional=(cp:number)=>cp>=0x1f1e6&&cp<=0x1f1ff;
const control=(c:Character)=>c.cp===13||c.cp===10||/^[\p{Cc}\p{Zl}\p{Zp}]$/u.test(c.value);
function hangul(cp:number):string{
 if(cp>=0x1100&&cp<=0x115f||cp>=0xa960&&cp<=0xa97c)return 'L';
 if(cp>=0x1160&&cp<=0x11a7||cp>=0xd7b0&&cp<=0xd7c6)return 'V';
 if(cp>=0x11a8&&cp<=0x11ff||cp>=0xd7cb&&cp<=0xd7fb)return 'T';
 if(cp>=0xac00&&cp<=0xd7a3)return (cp-0xac00)%28?'LVT':'LV';
 return '';
}
export function cursorCharacters(text:string):{chars:Character[];length:number}{
 const chars:Character[]=[];let byte=0,ri=0;
 for(const value of text){
  const c:Character={value,cp:value.codePointAt(0)!,byte,boundary:true},prev=chars.at(-1);
  if(prev){
   const a=hangul(prev.cp),b=hangul(c.cp);
   if(prev.cp===13&&c.cp===10)c.boundary=false;
   else if(control(prev)||control(c))c.boundary=true;
   else if(a==='L'&&['L','V','LV','LVT'].includes(b)||
    (a==='LV'||a==='V')&&(b==='V'||b==='T')||(a==='LVT'||a==='T')&&b==='T')c.boundary=false;
   else if(isExtend(value)||isSpacing(value)||c.cp===0x200d)c.boundary=false;
   else if(regional(prev.cp)&&regional(c.cp)&&ri%2)c.boundary=false;
   else if(prev.cp===0x200d&&pict(value)){
    let i=chars.length-2;while(i>=0&&isExtend(chars[i].value))i--;
    if(i>=0&&pict(chars[i].value))c.boundary=false;
   }
  }
  ri=regional(c.cp)?ri+1:0;
  chars.push(c);byte+=encoder.encode(value).length;
 }
 return {chars,length:byte};
}
const runWidth=(r:PangoRun)=>r.glyphs.reduce((sum,g)=>sum+g.width,0);
const runAt=(line:PangoLine,index:number)=>line.runs.find(r=>r.start<=index&&index<r.start+r.length);
function clusterX(run:PangoRun,index:number,trailing:boolean,chars:Character[]):number{
 const clusters=new Map<number,{left:number;right:number;glyphs:number[]}>();
 let x=0;
 for(const g of run.glyphs){
  const old=clusters.get(g.cluster);
  if(old){old.right=x+g.width;old.glyphs.push(g.id);}
  else clusters.set(g.cluster,{left:x,right:x+g.width,glyphs:[g.id]});
  x+=g.width;
 }
 const starts=[...clusters.keys()].sort((a,b)=>a-b);
 let i=starts.length-1;while(i>=0&&starts[i]>index)i--;
 if(i<0)return 0;
 const start=starts[i],end=starts[i+1]??run.start+run.length,c=clusters.get(start)!;
 const positions=chars.filter(v=>v.byte>=start&&v.byte<end&&v.boundary);
 const from=run.level&1?c.right:c.left,to=run.level&1?c.left:c.right;
 if(!positions.length)return from;
 let offset=positions.filter(v=>v.byte<index).length;
 if(trailing)offset=Math.min(offset+1,positions.length);
 // GDEF caret values are not present in the pinned guest fonts. Fail
 // explicitly for an unported font with actual ligature caret records.
 if(offset>0&&offset<positions.length){
  const gdef=run.font.match.font.face.tables.get('GDEF'),at=gdef?.u16(8)??0;
  if(at&&gdef!.u16(at+2))throw Error('GDEF ligature caret lookup is not implemented');
 }
 return Math.trunc(((positions.length-offset)*from+offset*to)/positions.length);
}
function indexToX(line:PangoLine,index:number,trailing:boolean,chars:Character[]):number{
 const run=runAt(line,index);
 if(!run)return line.logical.width;
 let i=chars.findIndex(c=>c.byte===index);
 if(i<0)return 0;
 if(trailing){
  while(i+1<chars.length&&chars[i+1].byte<line.start+line.length&&!chars[i+1].boundary)i++;
 }else{
  while(i>0&&chars[i].byte>line.start&&!chars[i].boundary)i--;
 }
 index=chars[i].byte;
 let x=0;
 for(const r of line.runs){if(r===run)return x+clusterX(r,index,trailing,chars);x+=runWidth(r);}
 return x;
}
export function cursorPositions(layout:PangoLayout,index:number):PangoCursorPositions|undefined{
 const {chars,length}=cursorCharacters(layout.text);
 if(!Number.isSafeInteger(index)||index<0||index>length||index!==length&&!chars.some(c=>c.byte===index))return;
 const line=[...layout.lines].reverse().find(l=>l.start<=index);
 if(!line)return;
 const dir=line.direction,base=dir&1,atStart=index===line.start,atEnd=index>=line.start+line.length;
 const prev=[...chars].reverse().find(c=>c.byte<index);
 const level1=atStart?base:runAt(line,prev?.byte??index)?.level??0;
 const level2=atEnd?base:runAt(line,index)?.level??0;
 const x1=atStart?(base?line.logical.width:0):indexToX(line,prev?.byte??index,true,chars);
 const x2=atEnd?(base?0:line.logical.width):indexToX(line,index,false,chars);
 const first=(level1&1)===base&&((level2&1)!==base||level1<level2);
 const run=runAt(line,index)??line.runs.at(-1),logical=run?.logical;
 const y=logical?line.baseline+logical.y:line.logical.y,height=logical?.height??line.logical.height;
 const r=(x:number):TextRectangle=>({x:line.logical.x+x,y,width:0,height});
 return {strong:r(first?x1:x2),weak:r(first?x2:x1)};
}

export interface VisualCursor {index:number;trailing:number}
// pango_layout_line_get_cursors and pango_layout_move_cursor_visually.
// Preserve UTF-8 byte index plus character trailing count at soft wraps.
export function moveCursorVisually(layout:PangoLayout,strong:boolean,index:number,trailing:number,direction:number):VisualCursor|undefined{
 const {chars,length}=cursorCharacters(layout.text),lines=layout.lines;
 const boundaries=[...chars.map(c=>c.byte),length];
 const startChar=boundaries.indexOf(index);
 if(startChar<0||!Number.isSafeInteger(trailing)||trailing<0||startChar+trailing>=boundaries.length||!lines.length)return;
 const lineAt=(p:number)=>lines.map(l=>l.start<=p).lastIndexOf(true);
 let lineIndex=lineAt(index);
 if(lineIndex<0)return;
 let line=lines[lineIndex];
 index=Math.min(boundaries[startChar+trailing],line.start+line.length);
 const sign=direction>=0?1:-1;
 function cursors(l:PangoLine){
  const end=l.start+l.length,ownsEnd=lines[lineAt(end)]===l;
  return [...chars.filter(c=>c.boundary).map(c=>c.byte),length]
   .filter(p=>p>=l.start&&(p<end||ownsEnd&&p===end))
   .map(p=>({pos:p,x:cursorPositions(layout,p)![strong?'strong':'weak'].x}))
   .sort((a,b)=>a.x-b.x);
 }
 let entries=cursors(line);
 const pos=cursorPositions(layout,index)?.[strong?'strong':'weak'];if(!pos)return;
 let vis=-1;
 for(let j=0;j<entries.length;j++)if(entries[j].x===pos.x){vis=j;if(sign<0)break;}
 if(vis===-1&&index===line.start+line.length)vis=line.direction===0?entries.length:0;
 const offStart=index===line.start&&(line.direction===0?sign<0:sign>0);
 const offEnd=index===line.start+line.length&&(line.direction===0?sign>0:sign<0);
 if(offStart||offEnd){
  lineIndex+=offStart?-1:1;
  if(lineIndex<0)return {index:-1,trailing:0};
  if(lineIndex>=lines.length)return {index:0x7fffffff,trailing:0};
  line=lines[lineIndex];
  const paragraphBoundary=offStart?line.start+line.length!==index:line.start!==index;
  entries=cursors(line);
  if(offStart&&sign<0)vis=entries.length+Number(paragraphBoundary);
  else if(offEnd&&sign>0)vis=-Number(paragraphBoundary);
 }
 vis+=sign;
 // GArray.len is guint; the native comparison of a negative vis_pos
 // with len-1 converts it to unsigned and selects the line end.
 let next=vis>=0&&vis<entries.length?entries[vis].pos:line.start+line.length;
 let tail=0;
 if(next===line.start+line.length&&line.length>0){
  let i=boundaries.indexOf(next);
  if(i<1)return;
  do{next=boundaries[--i];tail++;}while(next>line.start&&!chars[i]?.boundary);
 }
 return {index:next,trailing:tail};
}
