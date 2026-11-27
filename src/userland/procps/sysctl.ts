// procps-ng 4.0.4 src/sysctl.c
import type {CommandResult} from "../coreutils/common";
import {getopt,int32,bad,ok,errno,UsageError} from "../util-linux/getopt";
const help="\nUsage:\n sysctl [options] [variable[=value] ...]\n\nOptions:\n  -a, --all            display all variables\n  -A                   alias of -a\n  -X                   alias of -a\n      --deprecated     include deprecated parameters to listing\n      --dry-run        Print the key and values but do not write\n  -b, --binary         print value without new line\n  -e, --ignore         ignore unknown variables errors\n  -N, --names          print variable names without values\n  -n, --values         print only values of the given variable(s)\n  -p, --load[=<file>]  read values from file\n  -f                   alias of -p\n      --system         read values from all system directories\n  -r, --pattern <expression>\n                       select setting that match expression\n  -q, --quiet          do not echo variable set\n  -w, --write          enable writing a value to variable\n  -o                   does nothing\n  -x                   does nothing\n  -d                   alias of -h\n\n -h, --help     display this help and exit\n -V, --version  output version information and exit\n\nFor more details see sysctl(8).\n";
import type {DataIO} from '../dataIO';
const root='/proc/sys/';
const swap=(s:string,old:string,next:string)=>{const first=s.search(/[./]/);return first<0||s[first]===next?s:s.replace(/[./]/g,c=>c===old?next:old);};
const pathOf=(s:string)=>root+swap(s,'.','/');
const nameOf=(s:string)=>swap(s.slice(root.length),'/','.');
const deprecated=new Set(['base_reachable_time','retrans_time','neigh','route','secret_interval']);
interface Setting{path:string;value:string|null;ignore:boolean}
export async function main(argv:readonly string[],io:DataIO):Promise<CommandResult>{
 let names=false,printName=true,newline=true,ignore=false,quiet=false,write=false,all=false,old=false,dry=false,preload=false,system=false,file:string|undefined,pattern:RegExp|null=null,invalidPattern=false,args:string[]=[];
 const r=ok(),warn=(s:string)=>{r.stderr+='sysctl: '+s+'\n';};
 const fail=(s:string)=>{warn(s);r.status|=1;};
 if(!argv.length)return {stdout:'',stderr:help,status:1};
 const opts=[{short:'a',long:'all'},{short:'A',long:'A'},{short:'X',long:'X'},{short:'deprecated',long:'deprecated'},{short:'dry',long:'dry-run'},{short:'b',long:'binary'},{short:'e',long:'ignore'},{short:'N',long:'names'},{short:'n',long:'values'},{short:'p',long:'load',arg:'optional' as const},{short:'f',long:'f'},{short:'q',long:'quiet'},{short:'w',long:'write'},{short:'system',long:'system'},{short:'r',long:'pattern',arg:'required' as const},{short:'o',long:'o'},{short:'x',long:'x'},{short:'d',long:'d'}];
 try{const it=getopt(argv,opts,true);for(;;){const n=it.next();if(n.done){args=n.value;break;}const {option:o,value:v,provided}=n.value;switch(o){
 case 'h':case 'd':return ok(help);case 'V':return ok('sysctl from procps-ng 4.0.4\n');
 case 'a':case 'A':case 'X':all=true;break;case 'deprecated':old=true;break;case 'dry':dry=true;break;
 case 'b':newline=false;printName=false;break;case 'n':printName=false;break;case 'N':names=true;break;case 'e':ignore=true;break;case 'q':quiet=true;break;case 'w':write=true;break;case 'f':case 'p':preload=true;if(provided)file=v;break;
 case 'system':system=true;ignore=true;break;case 'r':try{pattern=new RegExp(v);invalidPattern=false;}catch{invalidPattern=true;}break;
 }}}catch(e){if(e instanceof UsageError)return {stdout:help,stderr:'sysctl: '+e.message+'\n',status:0};throw e;}
 const matches=(s:string)=>!invalidPattern&&(!pattern||pattern.test(s));
 const checked=async(p:string)=>{const resolved=await io.realpath(p);if(!resolved.startsWith(root)){fail('Path is not under '+root+': '+p);return false;}return true;};
 const walk=async(p:string,ancestors=new Set<string>()):Promise<string[]>=>{let entries:string[];let resolved:string;try{resolved=await io.realpath(p);if(resolved!='/proc/sys'&&!resolved.startsWith(root)){fail('Path is not under '+root+': '+p);return [];}if(ancestors.has(resolved))return [];ancestors=new Set(ancestors).add(resolved);entries=await io.list(p);}catch{fail('unable to open directory "'+p+'"');return [];}const out:string[]=[];for(const n of entries){if(n==='.'||n==='..'||!old&&deprecated.has(n))continue;const full=p.replace(/\/$/,'')+'/'+n;try{if((await io.stat(full)).isDirectory){if(await checked(full))out.push(...await walk(full+'/',ancestors));}else out.push(full);}catch(e){warn('cannot stat '+full+': '+errno(e));}}return out;};
 const read=async(name:string)=>{if(!name){fail('"" is an unknown key');return;}const p=pathOf(name),out=swap(name,'/','.');let st;try{st=await io.stat(p);}catch(e){if(!ignore)fail('cannot stat '+p+': '+errno(e));return;}if(!(st.mode&0o400)||!await checked(p))return;if(st.isDirectory){for(const x of await walk(p+'/'))await read(x.slice(root.length));return;}if(!matches(out))return;if(names){r.stdout+=out+'\n';return;}try{const s=await io.read(p);if(printName)for(const l of s.match(/[^\n]*\n|[^\n]+$/g)??[])r.stdout+=out+' = '+l.replace(/\n$/,'')+'\n';else r.stdout+=newline?s:s.replaceAll('\n','');}catch(e){const c=errno(e);if(c==='Permission denied')fail("permission denied on key '"+out+"'");else if(c!=='No such file or directory'||!ignore)fail('reading key "'+out+'": '+c);}};
 const parse=(line:string,label:string,index:number):Setting|null=>{let s=line.trim();if(s.length<2||/^[#;]/.test(s)||!matches(s))return null;const eq=s.indexOf('=');if(eq<0){if(s[0]==='-')return {path:pathOf(s.slice(1).trim()),value:null,ignore:false};warn(label+'('+index+'): invalid syntax, continuing...');return null;}const skip=s.startsWith('-');return {path:pathOf(s.slice(skip?1:0,eq).trim()),value:s.slice(eq+1).trim(),ignore:skip};};
 const apply=async(s:Setting)=>{if(s.value===null)return;let st;try{st=await io.stat(s.path);}catch(e){if(!ignore)fail('cannot stat '+s.path+': '+errno(e));return;}if(!await checked(s.path))return;const name=nameOf(s.path);
 if(!(st.mode&0o200)){warn('setting key "'+name+'": Operation not permitted');return;}if(st.isDirectory){warn('setting key "'+name+'": Is a directory');return;}
 if(!dry)try{await io.write(s.path,s.value+'\n');}catch(e){const reason=errno(e);if(['Permission denied','Operation not permitted','Read-only file system'].includes(reason)){warn('permission denied on key "'+name+'"'+(s.ignore?', ignoring':''));if(!s.ignore)r.status|=1;return;}if(!s.ignore)r.status|=1;warn('setting key "'+name+'": '+reason);return;}
 if(!quiet||dry)r.stdout+=names?name+'\n':printName?name+' = '+s.value+'\n':s.value+(newline?'\n':'');
 };
 if(all){for(const p of await walk(root))await read(p.slice(root.length));return r;}
 if(preload||system){
 const files:string[]=[];if(system){const seen=new Map<string,string>();for(const d of ['/etc/sysctl.d','/run/sysctl.d','/usr/local/lib/sysctl.d','/usr/lib/sysctl.d','/lib/sysctl.d'])try{for(const n of await io.list(d))if(n.endsWith('.conf')&&!seen.has(n))seen.set(n,d+'/'+n);}catch{}files.push(...[...seen].sort(([a],[b])=>a<b?-1:a>b?1:0).map(x=>x[1]));try{if((await io.stat('/etc/sysctl.conf')).isFile)files.push('/etc/sysctl.conf');}catch{}}
 else files.push(...(file!==undefined?[file]:!args.length?['/etc/sysctl.conf']:[]),...args);
 const settings:Setting[]=[];for(const f of files){if(system&&!quiet)r.stdout+='* Applying '+f+' ...\n';try{const text=f==='-'?await io.readStdin():await io.read(f);for(const [i,l] of text.split('\n').entries()){const s=parse(l,f,i+1);if(s)settings.push(s);}}catch(e){fail('cannot open "'+f+'": '+errno(e));}}
 for(const s of settings){if(s.value===null)continue;if(/[*?\[]/.test(s.path)){const first=s.path.search(/[*?\[]/),base=s.path.slice(0,s.path.lastIndexOf('/',first)+1);let re:RegExp;try{re=new RegExp('^'+s.path.replace(/[.()+^$|\\]/g,'\\$&').replace(/\*/g,'[^/]*').replace(/\?/g,'[^/]')+'$');}catch{continue;}for(const p of (await walk(base)).sort())if(re.test(p)&&!settings.some(x=>x.path===p))await apply({...s,path:p});}else await apply(s);}return r;
 }
 if(!args.length)return bad('sysctl',"no variables specified\nTry `sysctl --help' for more information.");
 if(names&&quiet)return bad('sysctl',"options -N and -q cannot coexist\nTry `sysctl --help' for more information.");
 for(const a of args)if(write||a.includes('=')){const s=parse(a,'command line',0);if(s)await apply(s);else r.status|=1;}else await read(a);
 return r;
}
