// GNU coreutils 9.7 src/numfmt.c (GPL-3.0-or-later).
// Copyright (C) 2013-2025 Free Software Foundation, Inc. Assaf Gordon.
import {quote,version,type CommandResult} from './common';
export interface NumfmtIO {read(n:number):Promise<Uint8Array>;write(s:string):Promise<void>}
type Scale='none'|'auto'|'si'|'iec'|'iec-i';
type Round='up'|'down'|'from-zero'|'towards-zero'|'nearest';
type Invalid='abort'|'fail'|'warn'|'ignore';
interface Options {from:Scale;to:Scale;round:Round;invalid:Invalid;fromUnit:bigint;toUnit:bigint;grouping:boolean;padding:number;zeroPadding:number;precision:number;suffix:string;prefix:string;postfix:string;delimiter?:string;lineDelimiter:string;header:number;debug:boolean;autoPadding:boolean;fields?:[number,number][]}
const q=(s:string)=>quote(s)===s?"'"+s+"'":quote(s);
const power=(s:string)=>s==='k'?1:s.length===1?'KMGTPEZYRQ'.indexOf(s)+1:0;
const base=(s:Scale)=>s==='iec'||s==='iec-i'?1024n:1000n;
const ten=(p:number)=>10n**BigInt(p);
const abs=(n:bigint)=>n<0n?-n:n;
function round(n:bigint,d:bigint,r:Round|'even'):bigint{
 const a=n/d,b=abs(n%d);if(!b)return a;
 const sign=n<0n?-1n:1n;
 if(r==='from-zero'||r==='up'&&sign>0n||r==='down'&&sign<0n)return a+sign;
 if(r==='nearest'&&b*2n>=d||r==='even'&&(b*2n>d||b*2n===d&&abs(a)%2n===1n))return a+sign;
 return a;
}
function fixed(n:bigint,d:bigint,p:number,zeroPadding:number):string{
 const scaled=round(n*ten(p),d,'even'),negative=n<0n;
 let s=abs(scaled).toString().padStart(p+1,'0');
 if(p)s=s.slice(0,-p)+'.'+s.slice(-p);
 return (negative?'-':'')+s.padStart(Math.max(0,zeroPadding-(negative?1:0)),'0');
}
class Conversion extends Error{}
const invalidNumber=(s:string)=>new Conversion('invalid number: '+q(s));
function parse_human_number(s:string,o:Options):{n:bigint;d:bigint;precision:number;loss:boolean}{
 const m=/^(-?)([0-9]*)(?:\.([0-9]*))?/.exec(s)!;
 if(!m[2]&&!m[3]||m[3]==='')throw invalidNumber(s);
 const digits=m[2].replace(/^0+/,'').length,frac=(m[3]??'').replace(/^0+/,'').length;
 if(digits>33||frac>33)throw new Conversion('value too large to be converted: '+q(s));
 let precision=(m[3]??'').length;
 let n=BigInt((m[2]||'0')+(m[3]??''))*(m[1]? -1n:1n),d=ten(precision);
 let rest=s.slice(m[0].length);if(rest){
  rest=rest.replace(/^[ \t]+/,'');
  const p=power(rest[0]??'');if(rest.length&&p===0)throw new Conversion('invalid suffix in input: '+q(s));
  if(o.from==='none')throw new Conversion('rejecting suffix in input: '+q(s)+' (consider using --from)');
  if(rest){rest=rest.slice(1);let b=base(o.from);if(o.from==='auto'&&rest.startsWith('i')){b=1024n;rest=rest.slice(1);}else if(o.from==='iec-i'){if(!rest.startsWith('i'))throw new Conversion("missing 'i' suffix in input: "+q(s)+' (e.g Ki/Mi/Gi)');rest=rest.slice(1);}
   if(rest)throw new Conversion('invalid suffix in input '+q(s)+': '+q(rest));
   n*=b**BigInt(p);precision=0;
  }
 }
 return {n:n*o.fromUnit,d:d*o.toUnit,precision,loss:digits>18||frac>18};
}
function general(n:bigint,d:bigint):string{
 const v=Number(n)/Number(d);let s=v.toPrecision(6);
 if(s.includes('e')){const [a,b]=s.split('e');return a.replace(/\.?0+$/,'')+'e'+(Number(b)<0?'-':'+')+String(Math.abs(Number(b))).padStart(2,'0');}
 return s.includes('.')?s.replace(/\.?0+$/,''):s;
}
function double_to_human(n:bigint,d:bigint,precision:number,o:Options):string{
 let x=0;for(let b=10n*d;abs(n)>=b;b*=10n)x++;
 const prec=o.precision<0?precision:o.precision;
 if(o.to==='none'&&x+prec>18)throw new Conversion((prec?"value/precision too large to be printed: '"+general(n,d)+'/'+prec+"'":"value too large to be printed: '"+general(n,d)+"'")+' (consider using --to)');
 if(x>32)throw new Conversion("value too large to be printed: '"+general(n,d)+"' (cannot handle values > 999Q)");
 if(o.to==='none'){n=round(n*ten(prec),d,o.round);return fixed(n,ten(prec),prec,o.zeroPadding)+o.suffix;}
 const b=base(o.to);let p=0;while(abs(n)>=d*b){d*=b;p++;}
 const adjust=o.precision<0?(abs(n)<d*10n?1:0):Math.min(p*3,o.precision);
 n=round(n*ten(adjust),d,o.round);d=ten(adjust);
 if(abs(n)>=d*b){d*=b;p++;}
 const decimals=o.precision<0?(n!==0n&&abs(n)<d*10n&&p>0?1:0):o.precision;
 return fixed(n,d,decimals,o.zeroPadding)+(p===1&&o.to==='si'?'k':p===0?'':p<=10?'KMGTPEZYRQ'[p-1]:'(error)')+(p&&o.to==='iec-i'?'i':'')+o.suffix;
}
function unit(s:string):bigint|undefined{
 const m=/^\s*\+?(\d+)([KkMGTPEZYRQ](i)?)?$/.exec(s);if(!m)return;
 const n=BigInt(m[1])*(m[2]?(m[3]?1024n:1000n)**BigInt(power(m[2][0])):1n);
 return n>0n&&n<=0xffffffffffffffffn?n:undefined;
}
function ranges(s:string):[number,number][]{
 const result:[number,number][]=[];
 for(const f of s.split(/[, \t]+/)){
  if(f==='-'){result.push([1,Infinity]);continue;}
  const m=/^(\d+)?(?:-(\d*)?)?$/.exec(f);
  if(!m||!f)throw Error('invalid field range '+q(f));
  const lo=m[1]?Number(m[1]):1,hi=f.includes('-')?(m[2]?Number(m[2]):Infinity):lo;
  if(!lo||!hi)throw Error('fields are numbered from 1');
  if(lo>hi)throw Error('invalid decreasing range');
  result.push([lo,hi]);
 }
 return result;
}
function parse_format_string(s:string,o:Options,diag:(s:string)=>void):string|undefined{
 let i=0;while(i<s.length&&(s[i]!=='%'||s[i+1]==='%'))i+=s[i]==='%'?2:1;
 if(i===s.length)return 'format '+q(s)+' has no % directive';
 o.prefix=s.slice(0,i-(s.slice(0,i).match(/%%/g)?.length??0));i++;let zero=false;
 while(s[i]===' '||s[i]==="'"||s[i]==='0'){if(s[i]==="'")o.grouping=true;if(s[i]==='0')zero=true;i++;}
 const m=/^[+-]?\d+/.exec(s.slice(i));if(m){const pad=Number(m[0]);i+=m[0].length;if(pad){if(o.debug&&o.padding&&!(zero&&pad>0))diag('--format padding overriding --padding');if(zero&&pad>0)o.zeroPadding=pad;else o.padding=pad;}}
 if(i===s.length)return 'format '+q(s)+' ends in %';
 if(s[i]==='.'){i++;const p=/^\d*/.exec(s.slice(i))![0];if(s[i]==='-'||s[i]==='+'||/^[ \t]/.test(s.slice(i)))return 'invalid precision in format '+q(s);o.precision=Number(p);i+=p.length;}
 if(s[i]!=='f')return 'invalid format '+q(s)+', directive must be %[0][\'][-][N][.][N]f';
 o.postfix=s.slice(++i);
 for(;i<s.length;i++)if(s[i]==='%'){if(s[i+1]!=='%')return 'format '+q(s)+' has too many % directives';i++;}
 if(!Number.isSafeInteger(o.padding)||Math.abs(o.padding)>1000000||o.zeroPadding>1000000||o.precision>10000)return 'format '+q(s)+' is too large';
}
const usage=()=>"Usage: numfmt [OPTION]... [NUMBER]...\nReformat NUMBER(s), or the numbers from standard input if none are specified.\n\nMandatory arguments to long options are mandatory for short options too.\n      --debug          print warnings about invalid input\n  -d, --delimiter=X    use X instead of whitespace for field delimiter\n      --field=FIELDS   replace the numbers in these input fields (default=1);\n                         see FIELDS below\n      --format=FORMAT  use printf style floating-point FORMAT;\n                         see FORMAT below for details\n      --from=UNIT      auto-scale input numbers to UNITs; default is 'none';\n                         see UNIT below\n      --from-unit=N    specify the input unit size (instead of the default 1)\n      --grouping       use locale-defined grouping of digits, e.g. 1,000,000\n                         (which means it has no effect in the C/POSIX locale)\n      --header[=N]     print (without converting) the first N header lines;\n                         N defaults to 1 if not specified\n      --invalid=MODE   failure mode for invalid numbers: MODE can be:\n                         abort (default), fail, warn, ignore\n      --padding=N      pad the output to N characters; positive N will\n                         right-align; negative N will left-align;\n                         padding is ignored if the output is wider than N;\n                         the default is to automatically pad if a whitespace\n                         is found\n      --round=METHOD   use METHOD for rounding when scaling; METHOD can be:\n                         up, down, from-zero (default), towards-zero, nearest\n      --suffix=SUFFIX  add SUFFIX to output numbers, and accept optional\n                         SUFFIX in input numbers\n      --to=UNIT        auto-scale output numbers to UNITs; see UNIT below\n      --to-unit=N      the output unit size (instead of the default 1)\n  -z, --zero-terminated    line delimiter is NUL, not newline\n      --help        display this help and exit\n      --version     output version information and exit\n\nUNIT options:\n  none       no auto-scaling is done; suffixes will trigger an error\n  auto       accept optional single/two letter suffix:\n               1K = 1000, 1k = 1000,\n               1Ki = 1024,\n               1M = 1000000,\n               1Mi = 1048576,\n  si         accept optional single letter suffix:\n               1k = 1000, 1K = 1000,\n               1M = 1000000,\n               ...\n  iec        accept optional single letter suffix:\n               1K = 1024, 1k = 1024,\n               1M = 1048576,\n               ...\n  iec-i      accept optional two-letter suffix:\n               1Ki = 1024, 1ki = 1024,\n               1Mi = 1048576,\n               ...\n\nFIELDS supports cut(1) style field ranges:\n  N    N'th field, counted from 1\n  N-   from N'th field, to end of line\n  N-M  from N'th to M'th field (inclusive)\n  -M   from first to M'th field (inclusive)\n  -    all fields\nMultiple fields/ranges can be separated with commas\n\nFORMAT must be suitable for printing one floating-point argument '%f'.\nOptional quote (%'f) will enable --grouping (if supported by current locale).\nOptional width value (%10f) will pad output. Optional zero (%010f) width\nwill zero pad the number. Optional negative values (%-10f) will left align.\nOptional precision (%.1f) will override the input determined precision.\n\nExit status is 0 if all input numbers were successfully converted.\nBy default, numfmt will stop at the first conversion error with exit status 2.\nWith --invalid='fail' a warning is printed for each conversion error\nand the exit status is 2.  With --invalid='warn' each conversion error is\ndiagnosed, but the exit status is 0.  With --invalid='ignore' conversion\nerrors are not diagnosed and the exit status is 0.\n\nExamples:\n  $ numfmt --to=si 1000\n            -> \"1.0k\"\n  $ numfmt --to=iec 2048\n           -> \"2.0K\"\n  $ numfmt --to=iec-i 4096\n           -> \"4.0Ki\"\n  $ echo 1K | numfmt --from=si\n           -> \"1000\"\n  $ echo 1K | numfmt --from=iec\n           -> \"1024\"\n  $ df -B1 | numfmt --header --field 2-4 --to=si\n  $ ls -l  | numfmt --header --field 5 --to=iec\n  $ ls -lh | numfmt --header --field 5 --from=iec --padding=10\n  $ ls -lh | numfmt --header --field 5 --from=iec --format %10f\n\nGNU coreutils online help: <https://www.gnu.org/software/coreutils/>\nReport any translation bugs to <https://translationproject.org/team/>\nFull documentation <https://www.gnu.org/software/coreutils/numfmt>\nor available locally via: info '(coreutils) numfmt invocation'\n";
export async function main(argv:readonly string[],io:NumfmtIO,env:Record<string,string>={}):Promise<CommandResult>{
 const o:Options={from:'none',to:'none',round:'from-zero',invalid:'abort',fromUnit:1n,toUnit:1n,grouping:false,padding:0,zeroPadding:0,precision:-1,suffix:'',prefix:'',postfix:'',lineDelimiter:'\n',header:0,debug:false,autoPadding:false};
 let stdout='',stderr='',status=0,format:string|undefined,valid=true;const operands:string[]=[];
 const result=()=>({stdout,stderr,status});const diag=(s:string)=>{stderr+='numfmt: '+s+'\n';};
 const fail=(s:string,help=false)=>{diag(s);status=1;if(help)stderr+="Try 'numfmt --help' for more information.\n";return result();};
 const longs=['from','from-unit','to','to-unit','round','grouping','padding','suffix','delimiter','field','debug','header','format','invalid','zero-terminated','help','version'];
 const noarg=['grouping','debug','zero-terminated','help','version'];
 for(let i=0;i<argv.length;i++){
  const a=argv[i];if(a==='--'){operands.push(...argv.slice(i+1));break;}if(a==='-'||!a.startsWith('-')){operands.push(a);if(env.POSIXLY_CORRECT!==undefined){operands.push(...argv.slice(i+1));break;}continue;}
  let opts:string[],v:string|undefined,long=false;
  if(a.startsWith('--')){
   long=true;const eq=a.indexOf('='),name=a.slice(2,eq<0?undefined:eq),matches=longs.filter(k=>k.startsWith(name)),opt=matches.includes(name)?name:matches.length===1?matches[0]:undefined;
   if(!opt)return fail(matches.length?"option '"+a+"' is ambiguous; possibilities: "+matches.map(k=>"'--"+k+"'").join(' '):"unrecognized option '"+a+"'",true);
   opts=[opt];if(!noarg.includes(opt)){v=eq>=0?a.slice(eq+1):opt==='header'?undefined:argv[++i];if(v===undefined&&opt!=='header')return fail("option '--"+opt+"' requires an argument",true);}else if(eq>=0)return fail("option '--"+opt+"' doesn't allow an argument",true);
  }else opts=[...a.slice(1)];
  for(let j=0;j<opts.length;j++){
   let opt=opts[j];if(!long&&opt==='d'){v=opts.slice(j+1).join('')||argv[++i];opts.length=j+1;if(v===undefined)return fail("option requires an argument -- 'd'",true);opt='delimiter';}else if(!long&&opt==='z')opt='zero-terminated';
   switch(opt){
   case 'help':stdout=usage();return result();
   case 'version':stdout=version('numfmt','Assaf Gordon');return result();
   case 'from':case 'to':case 'round':case 'invalid':{
    const values=opt==='from'?['none','auto','si','iec','iec-i']:opt==='to'?['none','si','iec','iec-i']:opt==='round'?['up','down','from-zero','towards-zero','nearest']:['abort','fail','warn','ignore'];
    const matches=values.filter(k=>k.startsWith(v!)),choice=values.includes(v!)?v:matches.length===1?matches[0]:undefined;
    if(!choice){diag((matches.length?'ambiguous':'invalid')+' argument '+q(v!)+" for '--"+opt+"'");stderr+='Valid arguments are:\n'+values.map(k=>"  - '"+k+"'\n").join('')+"Try 'numfmt --help' for more information.\n";status=1;return result();}
    if(opt==='from'||opt==='to')o[opt]=choice as Scale;else if(opt==='round')o.round=choice as Round;else o.invalid=choice as Invalid;break;
   }
   case 'from-unit':case 'to-unit':{const n=unit(v!);if(n===undefined)return fail('invalid unit size: '+q(v!));if(opt==='from-unit')o.fromUnit=n;else o.toUnit=n;break;}
   case 'grouping':o.grouping=true;break;
   case 'padding':if(!/^\s*[+-]?\d+$/.test(v!)||!Number(v)||Math.abs(Number(v))>1000000)return fail('invalid padding value '+q(v!));o.padding=Number(v);break;
   case 'field':if(o.fields)return fail('multiple field specifications');try{o.fields=ranges(v!);}catch(e){return fail((e as Error).message,true);}break;
   case 'delimiter':if(new TextEncoder().encode(v!).length>1)return fail('the delimiter must be a single character');o.delimiter=v||'\0';break;
   case 'zero-terminated':o.lineDelimiter='\0';break;
   case 'suffix':o.suffix=v!;break;
   case 'debug':o.debug=true;break;
   case 'header':if(v!==undefined&&(!/^\s*\+?\d+$/.test(v)||!Number(v)))return fail('invalid header value '+q(v));o.header=v===undefined?1:Number(v);break;
   case 'format':format=v;break;
   default:return fail("invalid option -- '"+opt+"'",true);
   }
  }
 }
 if(format!==undefined&&o.grouping)return fail('--grouping cannot be combined with --format');
 if(o.debug&&o.from==='none'&&o.to==='none'&&!o.grouping&&!o.padding&&format===undefined)diag('no conversion option specified');
 if(format!==undefined){const e=parse_format_string(format,o,diag);if(e)return fail(e);}
 if(o.grouping){if(o.to!=='none')return fail('grouping cannot be combined with --to');if(o.debug)diag('grouping has no effect in this locale');}
 o.autoPadding=!o.padding&&o.delimiter===undefined;
 const process_field=async(text:string,field:number):Promise<boolean>=>{
  if(!(o.fields?o.fields.some(([lo,hi])=>lo<=field&&field<=hi):field===1)){await io.write(text);return true;}
  if(o.suffix&&text.length>o.suffix.length&&text.endsWith(o.suffix))text=text.slice(0,-o.suffix.length);
  const s=text.replace(/^[ \t]+/,'');if(o.autoPadding)o.padding=s!==text||field>1?text.length:0;
  try{
   const {n,d,precision,loss}=parse_human_number(s,o);if(loss&&o.debug)diag('large input value '+q(s)+': possible precision loss');
   let out=double_to_human(n,d,precision,o);
   if(o.padding>0)out=out.padStart(o.padding);else if(o.padding<0)out=out.padEnd(-o.padding);
   await io.write(o.prefix+out+o.postfix);
  }catch(e){
   valid=false;if(o.invalid!=='ignore')diag((e as Error).message);
   if(o.invalid==='abort'){status=2;return false;}await io.write(text);
  }
  return true;
 };
 const process_line=async(line:string,newline:boolean):Promise<boolean>=>{
  let pos=0,field=0;for(;;){
   let end=pos;
   if(o.delimiter!==undefined){const next=line.indexOf(o.delimiter,pos);end=next<0?line.length:next;}
   else {while(end<line.length&&/[ \t\n]/.test(line[end]))end++;while(end<line.length&&!/[ \t\n]/.test(line[end]))end++;}
   if(!await process_field(line.slice(pos,end),++field))return false;
   if(end===line.length)break;await io.write(o.delimiter??' ');pos=end+1;
  }
  if(newline)await io.write(o.lineDelimiter);return true;
 };
 if(operands.length){if(o.debug&&o.header)diag('--header ignored with command-line input');for(const line of operands)if(!await process_line(line,true))return result();}
 else {
  const decoder=new TextDecoder('utf-8',{ignoreBOM:true});let pending='';
  const line=async(s:string,nl:boolean)=>{if(o.header>0){o.header--;await io.write(s+(nl?o.lineDelimiter:''));return true;}return process_line(s,nl);};
  for(;;){const b=await io.read(32768);if(!b.length)break;pending+=decoder.decode(b,{stream:true});let end:number;while((end=pending.indexOf(o.lineDelimiter))>=0){if(!await line(pending.slice(0,end),true))return result();pending=pending.slice(end+1);}}
  pending+=decoder.decode();if(pending&&!await line(pending,false))return result();
 }
 if(!valid){if(o.debug)diag('failed to convert some of the input numbers');if(o.invalid==='fail')status=2;}
 return result();
}
