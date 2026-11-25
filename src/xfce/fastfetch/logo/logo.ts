// fastfetch 2.71.0 src/logo/logo.c. ASCII source selection, line cache,
// positioning and remaining lines. Image and terminal graphics not yet ported.
import { vibeos, colors } from './builtin';
import { builtinLogos, type BuiltinLogo } from './builtinData';
import { ffParseColor } from '../common/impl/format';
import type { Guest } from '../guest';
import type { Line } from '../modules/types';
const RESET='\x1b[m';
const sgr=(s:string)=>s?'\x1b['+s+'m':'';
export interface LogoOptions {type?:string;source?:string;position?:string;printRemaining?:boolean; padding?:{left?:number;right?:number;top?:number;bottom?:number};color?:Record<string,string>;width?:number;height?:number}
export interface DisplayOptions {brightColor?:boolean;disableLinewrap?:boolean;hideCursor?:boolean;color?:{keys?:string;title?:string;output?:string;separator?:string};key?:{type?:string;paddingLeft?:number;width?:number};constants?:string[];duration?:{abbreviation?:boolean;spaceBeforeUnit?:string};percent?:{type?:number;ndigits?:number;spaceBeforeUnit?:string;width?:number;green?:number;yellow?:number;colorGreen?:string;colorYellow?:string;colorRed?:string};bar?:{width?:number;charElapsed?:string;charTotal?:string;colorElapsed?:string;colorTotal?:string;colorBorder?:string;borderLeft?:string;borderRight?:string}}
const native:BuiltinLogo={names:['vibeos'],rows:vibeos,colors:colors.map(String),colorKeys:'96',colorTitle:'94'};
export async function resolveLogo(guest:Guest,opt:LogoOptions):Promise<BuiltinLogo>{
 const source=opt.source??'vibeos',type=opt.type??'auto';
 if(type==='none'||source.toLowerCase()==='none')return {...native,rows:[]};
 if(type==='data'||type==='data-raw'||type==='file'||type==='file-raw'){
  const data=type.startsWith('file')?await guest.readText(source):source;
  if(data!==undefined)return {...native,rows:data.replace(/\r\n/g,'\n').split('\n')};
 }
 if(type==='small'||source.toLowerCase()==='small')return builtinLogos.find(l=>l.names.includes('unknown'))!;
 return [native,...builtinLogos].find(l=>l.names.some(n=>n.toLowerCase()===source.toLowerCase()))??native;
}
export function ffLogoPrint(lines:Line[],pipe:boolean,logo:BuiltinLogo,opt:LogoOptions={},display:DisplayOptions={}):string{
 const bright=display.brightColor!==false, bold=bright?'\x1b[1m':'';
 const linewrap=display.disableLinewrap!==false,hide=!!display.hideCursor;
 const palette=logo.colors.slice();
 for(const [k,v] of Object.entries(opt.color??{}))palette[Number(k)-1]=ffParseColor(v);
 let carry=palette[0]??'';
 const pos=opt.position??'left',left=opt.padding?.left??0,right=opt.padding?.right??4;
 const raw=opt.type==='data-raw'||opt.type==='file-raw';
 const cache:{text:string;width:number}[]=logo.rows.length?Array.from({length:opt.padding?.top??0},()=>({text:'',width:0})):[];
 for(const row of logo.rows){
  let text=(pipe?'':bold+sgr(carry))+' '.repeat(left),plain=' '.repeat(left);
  for(let i=0;i<row.length;i++){
   const c=row[i];
   if(!raw&&c==='$'&&i+1<row.length){
    const n=row[i+1];
    if(n==='$'){text+='$';plain+='$';i++;continue;}
    if(/[1-9]/.test(n)){carry=palette[Number(n)-1]??'';if(!pipe)text+='\x1b['+carry+'m';i++;continue;}
    if(pipe){i++;continue;}
   }
   const v=c==='\t'?'    ':c;text+=v;plain+=v;
  }
  const width=Array.from(plain).length;
  cache.push({text:width?text+(pipe?'':RESET):'',width});
 }
 const width=cache.length?Math.max(opt.width??0,...cache.map(r=>r.width))+right:0;
 let out=pipe?'':RESET+(hide?'\x1b[?25l':'')+(linewrap?'\x1b[?7l':'');
 if(pos==='top'&&cache.length)out+=cache.map(r=>r.text+'\n').join('')+'\n'.repeat(opt.padding?.bottom??0);
 const active=pos==='top'?[]:cache;
 const rightMove='\x1b[9999999C\x1b['+(width-1)+'D';
 for(let i=0;i<lines.length;i++){
  const row=active[i];
  if(pos==='right'){if(row)out+=rightMove+row.text+'\x1b[G';}
  else if(pos!=='top'&&active.length)out+=(row?.text??'')+' '.repeat(Math.max(0,width-(row?.width??0)));
  const line=lines[i];
  if(line.key!==null){
   const visible=line.key!==' '&&display.key?.type!=='none';
   if(visible){
    out+=' '.repeat(display.key?.paddingLeft??0);
    if(!pipe)out+=RESET+bold+sgr(line.keyColor??display.color?.keys??logo.colorKeys??logo.colors[1]??'');
    out+=line.key;
    if(!pipe)out+=RESET+sgr(display.color?.separator??'');
    out+=line.separator??': ';
    if(!pipe&&display.color?.separator)out+=RESET;
    const kw=line.keyWidth??display.key?.width??0;if(kw)out+='\x1b['+(kw+(pos==='left'?width:0))+'G';
   }
   if(!pipe)out+=RESET+sgr(line.outputColor??display.color?.output??'');
  }else if(line.kind==='title'&&!pipe&&display.color?.output)out+=RESET+sgr(display.color.output);
  out+=line.text+'\n';
 }
 if(opt.printRemaining!==false&&active.length){
  for(let i=lines.length;i<active.length;i++)out+=(pos==='right'?rightMove:'')+active[i].text+'\n';
  if(!pipe)out+=RESET;
 }
 if(!pipe)out+=(linewrap?'\x1b[?7h':'')+(hide?'\x1b[?25h':'');
 return out;
}
