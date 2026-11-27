// util-linux getopt_long("+...") CLI boundary. C locale.
import { reasons, type CommandResult } from '../coreutils/common';
export const errno=(e:unknown)=>{const code=(e as {code?:string})?.code??(e instanceof Error?e.message:String(e));return ({...reasons,ESRCH:'No such process',ENOSYS:'Function not implemented',EAGAIN:'Resource temporarily unavailable',EBADF:'Bad file descriptor',EINTR:'Interrupted system call',ENOLCK:'No locks available',ENOMEM:'Cannot allocate memory',EEXIST:'File exists',ENOTTY:'Inappropriate ioctl for device',ENOEXEC:'Exec format error'} as Record<string,string>)[code]??code;};
export const ok=(stdout=''):CommandResult=>({stdout,stderr:'',status:0});
export const bad=(name:string,msg:string,help=false,status=1):CommandResult=>({stdout:'',stderr:name+': '+msg+'\n'+(help?"Try '"+name+" --help' for more information.\n":''),status});
export class UsageError extends Error{readonly help:boolean;constructor(message:string,help=false){super(message);this.help=help;}}
export function int32(s:string,msg:string):number{
 if(!/^[ \t\n\r\v\f]*[+-]?[0-9]+$/.test(s))throw new UsageError(msg+": '"+s+"'");
 const x=BigInt(s.trim());if(x< -2147483648n||x>2147483647n)throw new UsageError(msg+": '"+s+"': Numerical result out of range");return Number(x);
}
export interface Option {short:string;long:string;arg?:'required'|'optional'}
export function* getopt(argv:readonly string[],specs:Option[],permute=false):Generator<{option:string;value:string;provided:boolean},string[]>{
 const all=[...specs,{short:'h',long:'help'},{short:'V',long:'version'}];
 const operands:string[]=[];let i=0;for(;i<argv.length;i++){
  const a=argv[i];if(a==='--'){i++;break;}if(a==='-'||!a.startsWith('-')){if(!permute)break;operands.push(a);continue;}
  if(a.startsWith('--')){
   const eq=a.indexOf('='),name=a.slice(2,eq<0?undefined:eq),matches=all.filter(o=>o.long.startsWith(name)),o=matches.find(o=>o.long===name)??(matches.length===1?matches[0]:undefined);
   if(!o)throw new UsageError(matches.length?"option '"+a+"' is ambiguous; possibilities: "+matches.map(o=>"'--"+o.long+"'").join(' '):"unrecognized option '"+a+"'",true);
   let value=eq<0?'':a.slice(eq+1);
   if(!o.arg&&eq>=0)throw new UsageError("option '--"+o.long+"' doesn't allow an argument",true);
   if(o.arg==='required'&&eq<0){if(++i>=argv.length)throw new UsageError("option '--"+o.long+"' requires an argument",true);value=argv[i];}
   yield {option:o.short,value,provided:eq>=0||o.arg==='required'};
  }else for(let j=1;j<a.length;j++){
   const o=all.find(o=>o.short===a[j]);if(!o)throw new UsageError("invalid option -- '"+a[j]+"'",true);
   let value='',provided=false;if(o.arg){value=a.slice(j+1);provided=!!value||o.arg==='required';if(!value&&o.arg==='required'){if(++i>=argv.length)throw new UsageError("option requires an argument -- '"+o.short+"'",true);value=argv[i];}j=a.length;}
   yield {option:o.short,value,provided};
  }
 }return [...operands,...argv.slice(i)];
}
