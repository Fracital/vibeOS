/*
 * Copyright (c) 1989 The Regents of the University of California.
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions
 * are met:
 * 1. Redistributions of source code must retain the above copyright
 *    notice, this list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright
 *    notice, this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. All advertising materials mentioning features or use of this software
 *    must display the following acknowledgement:
 *	This product includes software developed by the University of
 *	California, Berkeley and its contributors.
 * 4. Neither the name of the University nor the names of its contributors
 *    may be used to endorse or promote products derived from this software
 *    without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE REGENTS AND CONTRIBUTORS ``AS IS'' AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
 * IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
 * ARE DISCLAIMED.  IN NO EVENT SHALL THE REGENTS OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
 * HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
 * LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY
 * OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF
 * SUCH DAMAGE.
 */

// util-linux 2.41.5 hexdump.c, hexdump-parse.c, hexdump-display.c, hexdump-conv.c.
import type { CommandResult } from '../coreutils/common';
export interface HexFile {size?:bigint;regular?:boolean;read(n:number):Promise<Uint8Array>;seek(offset:bigint):Promise<void>;close():Promise<void>}
export interface HexIO {stdin:HexFile;open(path:string):Promise<HexFile>;write(bytes:Uint8Array):Promise<void>}
interface Print {prefix:string;code:string;flags:string;width:number;precision?:number;bytes:number}
interface Unit {reps:number;explicit:boolean;bytes:number;prints:Print[];end:boolean}
type Format=Unit[];
const byteString=(bytes:Uint8Array)=>Array.from(bytes,b=>String.fromCharCode(b)).join('');
const toBytes=(text:string)=>Uint8Array.from(text,c=>c.charCodeAt(0));
const escapes:Record<string,string>={a:'\x07',b:'\b',f:'\f',n:'\n',r:'\r',t:'\t',v:'\v'};
const space=(c:string)=>/\s/.test(c);
const printable=(n:number)=>n>=32&&n<=126;
const failure=(message:string):never=>{throw Error(message);};
const errReason=(e:unknown)=>({ENOENT:'No such file or directory',EACCES:'Permission denied',EISDIR:'Is a directory',ESPIPE:'Illegal seek',EINVAL:'Invalid argument',EIO:'Input/output error'}[(e as {code?:string})?.code??'']??String((e as Error).message??e));
function add_fmt(format:string,colors:boolean):Format{
 const result:Format=[];let pos=0;
 const skip=()=>{while(pos<format.length&&space(format[pos]))pos++;};
 const count=()=>{const m=/^\d+/.exec(format.slice(pos));if(!m)return undefined;pos+=m[0].length;const n=Number(m[0]);if(!Number.isSafeInteger(n)||n>0x7fffffff)failure('bad format {'+format+'}');return n;};
 const bad=()=>failure('bad format {'+format+'}');
 while(pos<format.length){
  skip();if(pos===format.length)break;const reps=count();if(reps!==undefined){if(pos===format.length||(!space(format[pos])&&format[pos]!=='/'))bad();pos++;skip();}
  if(format[pos]==='/'){pos++;skip();}
  const bytes=count()??0;if(bytes){if(pos===format.length||!space(format[pos]))bad();skip();}
  if(format[pos++]!=='"')bad();const finish=format.indexOf('"',pos);if(finish<0)bad();
  const text=byteString(new TextEncoder().encode(format.slice(pos,finish).replace(/\\(.)/gs,(_,c:string)=>escapes[c]??c)));pos=finish+1;
  const prints:Print[]=[];let p=0,converted=0,consumed=0,end=false;
  while(p<text.length){
   const percent=text.indexOf('%',p);if(percent<0){prints.push({prefix:text.slice(p),code:'',flags:'',width:0,bytes:0});break;}
   const prefix=text.slice(p,percent);const m=/^%([#\-+ 0]*)(\d*)(?:\.(\d+))?(_[aA][dox]|_[cpu]|.)/s.exec(text.slice(percent));if(!m)failure('bad format {'+text+'}');
   const code=m![4],width=Number(m![2]||0),precision=m![3]===undefined?undefined:Number(m![3]);let n=0;
   if(code[0]==='_'&&['a','A'].includes(code[1])){end ||= code[1]==='A';}
   else if(['c','_c','_p','_u'].includes(code)){n=bytes||1;if(n!==1)failure('bad byte count for conversion character '+code);}
   else if(/^[diouxX]$/.test(code)){n=bytes||4;if(![1,2,4,8].includes(n))failure('bad byte count for conversion character '+code);}
   else if(/^[efgEG]$/.test(code)){n=bytes||8;if(![4,8].includes(n))failure('bad byte count for conversion character '+code);}
   else if(code==='s'){if(!bytes&&precision===undefined)failure('%s requires a precision or a byte count');n=bytes||precision!;}
   else failure('bad conversion character %'+(code==='_'?text.slice(percent+1,percent+4):code));
   if(n&&bytes&&converted++)failure('byte count with multiple conversion characters');
   consumed+=n;p=percent+m![0].length;
   if(text.startsWith('_L',p)){const close=text.lastIndexOf(']');if(close<p)failure('bad conversion character %_L');if(colors)failure('color condition provider unavailable');p=close+1;}
   prints.push({prefix,code,flags:m![1],width,precision,bytes:n});
  }
  result.push({reps:reps??1,explicit:reps!==undefined,bytes:bytes||consumed,prints,end});
 }
 return result;
}
function block_size(fs:Format):number{return fs.reduce((sum,u)=>sum+u.bytes*u.reps,0);}
function rewrite_rules(fs:Format,block:number):void{
 const unit=fs.at(-1);const size=block_size(fs);if(unit&&!unit.explicit&&unit.bytes&&size<block)unit.reps+=Math.floor((block-size)/unit.bytes);
}
const controlNames=['nul','soh','stx','etx','eot','enq','ack','bel','bs','ht','lf','vt','ff','cr','so','si','dle','dc1','dc2','dc3','dc4','nak','syn','etb','can','em','sub','esc','fs','gs','rs','us'];
function conv_c(b:number):string{return ({0:'\\0',7:'\\a',8:'\\b',9:'\\t',10:'\\n',11:'\\v',12:'\\f',13:'\\r'} as Record<number,string>)[b]??(printable(b)?String.fromCharCode(b):b.toString(8).padStart(3,'0'));}
function integer(n:bigint,code:string,p:Print):string{
 const base=code==='o'?8:code==='x'||code==='X'?16:10;
 let digits=(n<0n?-n:n).toString(base);if(code==='X')digits=digits.toUpperCase();
 if(p.precision===0&&n===0n)digits='';if(p.precision!==undefined)digits=digits.padStart(p.precision,'0');
 let prefix=n<0n?'-':/^[di]$/.test(code)?p.flags.includes('+')?'+':p.flags.includes(' ')?' ':'':'';
 if(p.flags.includes('#')){if(base===8&&!digits.startsWith('0'))prefix+='0';if(base===16&&n!==0n)prefix+=code==='X'?'0X':'0x';}
 const pad=Math.max(0,p.width-prefix.length-digits.length);
 if(p.flags.includes('-'))return prefix+digits+' '.repeat(pad);
 if(p.flags.includes('0')&&p.precision===undefined)return prefix+'0'.repeat(pad)+digits;
 return ' '.repeat(pad)+prefix+digits;
}
function stringField(s:string,p:Print):string{if(p.precision!==undefined)s=s.slice(0,p.precision);return p.flags.includes('-')?s.padEnd(p.width):s.padStart(p.width);}
function print(p:Print,buf:Uint8Array,offset:number,address:bigint,valid:number,atEnd=false):string{
 if(!p.code)return p.prefix;
 if(atEnd&&p.code[0]!=='_')return '';
 if(!atEnd&&offset>=valid)return p.prefix+' '.repeat(p.width);
 if(p.code.startsWith('_a')||p.code.startsWith('_A'))return p.prefix+integer(address+BigInt(offset),p.code[2],p);
 const b=buf[offset]??0;
 if(p.code==='c')return p.prefix+stringField(String.fromCharCode(b),p);
 if(p.code==='_c')return p.prefix+stringField(conv_c(b),p);
 if(p.code==='_p')return p.prefix+stringField(printable(b)?String.fromCharCode(b):'.',p);
 if(p.code==='_u'){const c=b<32?controlNames[b]:b===127?'del':printable(b)?String.fromCharCode(b):undefined;return p.prefix+(c!==undefined?stringField(c,p):integer(BigInt(b),'x',p));}
 if(p.code==='s'){let end=offset;while(end<buf.length&&buf[end]!==0)end++;return p.prefix+stringField(byteString(buf.subarray(offset,end)),p);}
 if(/^[efgEG]$/.test(p.code)){
  const data=new DataView(buf.buffer,buf.byteOffset+offset,p.bytes);const n=p.bytes===4?data.getFloat32(0,true):data.getFloat64(0,true);
  const prec=p.precision??6;let s=Number.isNaN(n)?'nan':!Number.isFinite(n)?(n<0?'-inf':'inf'):p.code==='f'?n.toFixed(prec):p.code.toLowerCase()==='e'?n.toExponential(prec):n.toPrecision(prec||1);
  s=s.replace(/e([+-])(\d)$/,'e$10$2');if(p.code==='E'||p.code==='G')s=s.toUpperCase();return p.prefix+stringField(s,{...p,precision:undefined});
 }
 let n=0n;for(let i=p.bytes-1;i>=0;i--)n=(n<<8n)|BigInt(buf[offset+i]??0);if(/^[di]$/.test(p.code))n=BigInt.asIntN(p.bytes*8,n);
 return p.prefix+integer(n,p.code,p);
}
function display(fs:Format,buf:Uint8Array,address:bigint,valid:number):string{
 let offset=0,out='';for(const u of fs){if(u.end)break;for(let i=0;i<u.reps;i++){let s='';for(const p of u.prints){s+=print(p,buf,offset,address,valid);offset+=p.bytes;}if(u.reps>1&&i===u.reps-1&&u.prints.at(-1)?.code===''&&/\s$/.test(u.prints.at(-1)!.prefix))s=s.slice(0,-1);out+=s;}}return out;
}
const standard:Record<string,string[]>={b:['"%07.7_Ax\\n"','"%07.7_ax " 16/1 "%03o " "\\n"'],X:['"%07.7_Ax\\n"','"%07.7_ax " 16/1 " %02x " "\\n"'],c:['"%07.7_Ax\\n"','"%07.7_ax " 16/1 "%3_c " "\\n"'],C:['"%08.8_Ax\\n"','"%08.8_ax  " 8/1 "%02x " "  " 8/1 "%02x " ','"  |" 16/1 "%_p" "|\\n"'],d:['"%07.7_Ax\\n"','"%07.7_ax " 8/2 "  %05u " "\\n"'],o:['"%07.7_Ax\\n"','"%07.7_ax " 8/2 " %06o " "\\n"'],x:['"%07.7_Ax\\n"','"%07.7_ax " 8/2 "   %04x " "\\n"'],default:['"%07.7_Ax\\n"','"%07.7_ax " 8/2 "%04x " "\\n"']};
const help=(program:string)=>`
Usage:
 ${program} [options] <file>...

Display file contents in hexadecimal, decimal, octal, or ascii.

Options:
 -b, --one-byte-octal      one-byte octal display
 -X, --one-byte-hex        one-byte hexadecimal display
 -c, --one-byte-char       one-byte character display
 -C, --canonical           canonical hex+ASCII display
 -d, --two-bytes-decimal   two-byte decimal display
 -o, --two-bytes-octal     two-byte octal display
 -x, --two-bytes-hex       two-byte hexadecimal display
 -L, --color[=<mode>]      interpret color formatting specifiers
                             colors are enabled by default
 -e, --format <format>     format string to be used for displaying data
 -f, --format-file <file>  file that contains format strings
 -n, --length <length>     interpret only length bytes of input
 -s, --skip <offset>       skip offset bytes from the beginning
 -v, --no-squeezing        output identical lines

 -h, --help                display this help
 -V, --version             display version

Arguments:
 Values for <length> and <offset> may be followed by a suffix: KiB, MiB,
 GiB, TiB, PiB, EiB, ZiB, or YiB (where the "iB" is optional).

For more details see hexdump(1).
`;
const longopts:Record<string,string>={'one-byte-octal':'b','one-byte-hex':'X','one-byte-char':'c',canonical:'C','two-bytes-decimal':'d','two-bytes-octal':'o','two-bytes-hex':'x',format:'e','format-file':'f',color:'L',length:'n',skip:'s','no-squeezing':'v',help:'h',version:'V'};
function strtosize(value:string,label:string):bigint{
 const m=/^\s*(\+?(?:0[xX][0-9a-fA-F]+|\d+))(?:\.(\d+))?([KMGTPEZYkmgtpezy](?:iB|B)?)?$/.exec(value);
 if(!m)failure("failed to parse "+label+": '"+value+"': Invalid argument");
 let n=BigInt(m![1]);const suffix=m![3];let factor=1n;if(suffix){const power='KMGTPEZY'.indexOf(suffix[0].toUpperCase())+1;factor=BigInt(suffix.endsWith('B')&&!suffix.endsWith('iB')?1000:1024)**BigInt(power);}
 n*=factor;if(m![2])n+=BigInt(m![2])*factor/(10n**BigInt(m![2].length));
 if(n>0xffffffffffffffffn)failure("failed to parse "+label+": '"+value+"': Numerical result out of range");return n;
}
export async function main(argv:readonly string[],io:HexIO,env:Record<string,string>={},program='hexdump'):Promise<CommandResult>{
 const formats:string[]=[],paths:string[]=[];let length:bigint|undefined,skip=0n,all=false,colors=false,stderr='',status=0;
 const result=(stdout=''):CommandResult=>({stdout,stderr,status});
 const bad=(s:string):never=>failure(s+"\nTry '"+program+" --help' for more information.");
 try{
  for(let i=0;i<argv.length;i++){
   const arg=argv[i];if(arg==='--'){paths.push(...argv.slice(i+1));break;}if(arg==='-'||!arg.startsWith('-')){paths.push(arg);if(env.POSIXLY_CORRECT!==undefined){paths.push(...argv.slice(i+1));break;}continue;}
   let opts:string[],value:string|undefined,longName:string|undefined;
   if(arg.startsWith('--')){const eq=arg.indexOf('='),name=arg.slice(2,eq<0?undefined:eq),matches=Object.keys(longopts).filter(k=>k.startsWith(name));longName=matches.includes(name)?name:matches.length===1?matches[0]:undefined;if(!longName)bad(matches.length?"option '"+arg+"' is ambiguous; possibilities: "+matches.map(k=>"'--"+k+"'").join(' '):"unrecognized option '"+arg+"'");opts=[longopts[longName!]];if('efns'.includes(opts[0])){value=eq>=0?arg.slice(eq+1):argv[++i];if(value===undefined)bad("option '--"+longName+"' requires an argument");}else if(opts[0]==='L'){value=eq>=0?arg.slice(eq+1):undefined;}else if(eq>=0)bad("option '--"+longName+"' doesn't allow an argument");}
   else opts=[...arg.slice(1)];
   for(let j=0;j<opts.length;j++){
    const c=opts[j];if(!longName&&'efnsL'.includes(c)){const tail=opts.slice(j+1).join('');value=tail|| (c==='L'?undefined:argv[++i]);opts.length=j+1;if(value===undefined&&c!=='L')bad("option requires an argument -- '"+c+"'");}
    if(Object.hasOwn(standard,c)){formats.push(...standard[c]);continue;}
    switch(c){
     case 'h':return result(help(program));case 'V':return result(program+' from util-linux 2.41.5\n');case 'v':all=true;break;
     case 'n':length=strtosize(value!,'length');break;case 's':skip=strtosize(value!,'offset');break;case 'e':formats.push(value!);break;
     case 'L':{const mode=value?.replace(/^=/,'')??'auto';if(!['always','never','auto'].includes(mode))failure("unsupported color mode: '"+mode+"'");colors=mode==='always';break;}
     case 'f':{let f:HexFile;try{f=await io.open(value!);}catch(e){failure("can't read "+value+': '+errReason(e));}let text='';try{for(;;){const b=await f!.read(8192);if(!b.length)break;text+=byteString(b);}}finally{await f!.close();}for(const line of text.split('\n'))if(line.trim()&&!line.trimStart().startsWith('#'))formats.push(line);break;}
     default:bad("invalid option -- '"+c+"'");
    }
   }
  }
  if(!formats.length)formats.push(...standard[program==='hd'?'C':'default']);
  const fs=formats.map(f=>add_fmt(f,colors));const block=Math.max(0,...fs.map(block_size));if(!Number.isSafeInteger(block)||block>0x7fffffff)failure('format block size too large');
  fs.forEach(f=>rewrite_rules(f,block));const end=fs.flat().filter(u=>u.end).at(-1);
  if(!block||length===0n)return result();
  let address=0n,previous:Uint8Array|undefined,dup=false,valid=0,opened=false;const buf=new Uint8Array(block);
  const write=async(s:string)=>{if(s.length)await io.write(toBytes(s));};
  const flush=async()=>{if(valid===block&&!all&&previous&&buf.every((v,i)=>v===previous![i])){if(!dup)await write('*\n');dup=true;}else{for(const f of fs)await write(display(f,buf,address,valid));dup=false;previous=buf.slice();}address+=BigInt(valid);valid=0;buf.fill(0);};
  for(const path of paths.length?paths:[undefined]){
   if(length===0n)break;let file:HexFile;try{file=path===undefined?io.stdin:await io.open(path);}catch(e){status=1;stderr+=program+': '+path+': '+errReason(e)+'\n';continue;}opened=true;
   try{
    if(skip){if(path!==undefined&&file.regular&&file.size!==undefined&&skip>file.size){skip-=file.size;address+=file.size;continue;}try{await file.seek(skip);}catch(e){failure((path??'stdin')+': '+errReason(e));}address+=skip;skip=0n;}
    while(length!==0n){const n=Number(length!==undefined&&length<BigInt(block-valid)?length:BigInt(block-valid));let chunk:Uint8Array;try{chunk=await file.read(n);}catch(e){stderr+=program+': '+(path??'stdin')+': '+errReason(e)+'\n';break;}if(!chunk.length)break;buf.set(chunk,valid);valid+=chunk.length;if(length!==undefined)length-=BigInt(chunk.length);if(valid===block)await flush();}
   }finally{if(path!==undefined)await file.close();}
  }
  if(!opened&&paths.length)stderr+=program+': all input file arguments failed\n';
  if(valid)await flush();
  if(end&&address)await write(end.prints.map(p=>print(p,new Uint8Array(),0,address,0,true)).join(''));
  return result();
 }catch(e){status=1;stderr+=program+': '+String((e as Error).message??e)+'\n';return result();}
}
