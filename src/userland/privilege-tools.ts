// GNU coreutils 9.7 src/{runcon,chcon,chroot}.c and
// util-linux 2.41.5 sys-utils/{unshare,nsenter,setpriv}.c.
// Upstream GPL-3.0-or-later (coreutils), GPL-2.0-or-later (util-linux).
// Security transitions must execute atomically in a real kernel provider.
import {commandUsage} from './command-usage';
import {parseOptions,forcedQuote,errorReason,success,failure} from './coreutils/standard-options';
import type {CommandResult} from './coreutils/common';
import {getopt,bad,int32,UsageError,type Option} from './util-linux/getopt';
export type PrivilegeName='runcon'|'chcon'|'chroot'|'unshare'|'nsenter'|'setpriv';
type Value=string|boolean|string[];
export interface PrivilegePlan {name:PrivilegeName;options:Record<string,Value>;argv:string[]}
export interface PrivilegeIO {
 stat(path:string):Promise<{isDirectory:boolean}>;
 context?(path?:string):Promise<string>;
 execute?(plan:PrivilegePlan):Promise<CommandResult>;
}
const q=forcedQuote;
const ns=(keys:string[])=>keys.map(s=>{const [short,long]=s.split(':');return {short,long,arg:'optional'} as Option;});
const namespace=ns(['m:mount','u:uts','i:ipc','n:net','p:pid','U:user','C:cgroup','T:time']);
const opt=(long:string,short=long,arg?:'required'|'optional'):Option=>({short,long,arg});
const req=(...names:string[])=>names.map(n=>opt(n,n,'required'));
const switches=(...names:string[])=>names.map(n=>opt(n));
const unshareOptions=[...namespace,opt('mount-proc','mount-proc','optional'),opt('mount-binfmt','mount-binfmt','optional'),opt('load-interp','l','required'),...req('propagation','map-user','map-group','map-users','map-groups','setgroups','monotonic','boottime'),opt('root','R','required'),opt('wd','w','required'),opt('setuid','S','required'),opt('setgid','G','required'),opt('map-root-user','r'),opt('map-current-user','c'),opt('fork','f'),opt('kill-child','kill-child','optional'),...switches('map-auto','keep-caps')];
const nsenterOptions=[...namespace,opt('all','a'),opt('target','t','required'),opt('net-socket','N','required'),opt('setuid','S','optional'),opt('setgid','G','optional'),opt('root','r','optional'),opt('wd','w','optional'),opt('wdns','W','required'),opt('env','e'),opt('no-fork','F'),opt('join-cgroup','c'),opt('follow-context','Z'),...switches('user-parent','keep-caps','preserve-credentials')];
const setprivOptions=[opt('dump','d'),opt('nnp','no-new-privs'),opt('no-new-privs'),...req('ambient-caps','inh-caps','bounding-set','ruid','euid','rgid','egid','reuid','regid','groups','securebits','pdeathsig','ptracer','selinux-label','apparmor-profile','landlock-access','landlock-rule','seccomp-filter'),...switches('clear-groups','keep-groups','init-groups','reset-env')];
export async function main(name:PrivilegeName,args:string[],io:PrivilegeIO,env:Record<string,string>={}):Promise<CommandResult>{
 const err=(msg:string,help=false,status=1)=>bad(name,msg,help,status);
 const options:Record<string,Value>={};let argv:string[]=[];
 if(args.length===1&&['--help','--version'].includes(args[0]))return success(commandUsage[name][args[0]==='--help'?'help':'version']);
 if(name==='unshare'||name==='nsenter'||name==='setpriv'){
  const specs=name==='unshare'?unshareOptions:name==='nsenter'?nsenterOptions:setprivOptions;
  try{const iter=getopt(args,specs);for(;;){const r=iter.next();if(r.done){argv=r.value;break;}const {option,value,provided}=r.value;if(option==='h'||option==='V')return success(commandUsage[name][option==='h'?'help':'version']);
   const long=specs.find(s=>s.short===option)!.long;
   if(name==='nsenter'&&long==='target')int32(value,'failed to parse pid');
   if(name==='unshare'&&long==='propagation'&&!['slave','shared','private','unchanged'].includes(value))return err('unsupported propagation mode: '+value);
   if(name==='unshare'&&long==='setgroups'&&!['allow','deny'].includes(value))return err('unsupported --setgroups argument '+q(value));
   if(name==='setpriv'&&['landlock-rule','landlock-access'].includes(long)){const old=options[long] as string[]|undefined;options[long]=[...old??[],value];}
   else options[long]=provided?value:true;
  }}catch(e){return e instanceof UsageError?err(e.message,e.help):err(errorReason(e));}
  if(name==='unshare'){
   if('mount-proc'in options||'mount-binfmt'in options||'load-interp'in options)options.mount??=true;
   if('mount-binfmt'in options||'load-interp'in options||['map-root-user','map-current-user','map-auto','map-user','map-group','map-users','map-groups'].some(x=>x in options))options.user??=true;
   if('kill-child'in options)options.fork=true;
  }
  if(name==='nsenter'&&!('target'in options)&&(['all','net-socket','join-cgroup','follow-context'].some(n=>n in options)||namespace.some(n=>options[n.long]===true)))return err('no target PID specified');
  if(name==='setpriv'){
   if(options.dump&&(argv.length||Object.keys(options).length>1))return err('--dump is incompatible with all other options');
   if(!options.dump&&!argv.length)return err('No program specified');
   const groups=['clear-groups','keep-groups','init-groups','groups'];const count=groups.filter(x=>x in options).length;if(count>1)return err('mutually exclusive arguments: --clear-groups --keep-groups --init-groups --groups');
   if(!count&&['rgid','egid','regid'].some(x=>x in options))return err('--[re]gid requires --keep-groups, --clear-groups, --init-groups, or --groups');
  }else if(!argv.length)argv=[env.SHELL||'/bin/sh'];
 }else {
  const specs=name==='chroot'?[{long:'userspec',arg:'required' as const,apply:(v?:string)=>options.userspec=v!},{long:'groups',arg:'required' as const,apply:(v?:string)=>options.groups=v!},{long:'skip-chdir',apply:()=>options['skip-chdir']=true}]:
   [...['user','role','type','range'].map((long,i)=>({long,short:'urtl'[i],arg:'required' as const,apply:(v?:string)=>options[long]=v!})),...(name==='runcon'?[{long:'compute',short:'c',apply:()=>options.compute=true}]:[
   {long:'reference',arg:'required' as const,apply:(v?:string)=>options.reference=v!},{long:'recursive',short:'R',apply:()=>options.recursive=true},{long:'verbose',short:'v',apply:()=>options.verbose=true},{long:'changes',short:'c',apply:()=>options.changes=true},{long:'no-dereference',short:'h',apply:()=>options.dereference=false},{long:'dereference',apply:()=>options.dereference=true},...['H','L','P'].map(short=>({long:'traverse-'+short,short,hidden:true,apply:()=>options.traverse=short}))])];
  const parsed=parseOptions(name,args,()=>commandUsage[name].help,'',specs,name==='runcon'||name==='chroot'?{...env,POSIXLY_CORRECT:'1'}:env);
  if(!Array.isArray(parsed))return parsed.status&&name==='chroot'?{...parsed,status:125}:parsed;
  argv=parsed;
  if(name==='chroot'){
   if(!argv.length)return err('missing operand',true,125);
   if(options['skip-chdir']&&argv[0]!=='/')return err("option --skip-chdir only permitted if NEWROOT is old '/'",true,125);
   try{if(!(await io.stat(argv[0])).isDirectory)return err('cannot change root directory to '+q(argv[0])+': Not a directory',false,125);}catch(e){return err('cannot change root directory to '+q(argv[0])+': '+errorReason(e),false,125);}
   options.root=argv.shift()!;if(!argv.length)argv=[env.SHELL||'/bin/sh','-i'];
  }else {
   const component=['user','role','type','range'].some(n=>n in options);
   if(name==='runcon'&&!argv.length){if(!io.context)return err('SELinux context provider unavailable');try{return success((await io.context())+'\n');}catch(e){return err('failed to get current context: '+errorReason(e));}}
   if(!component&&!('reference'in options))options.context=argv.shift()??'';
   if(!argv.length)return err('missing operand',true,name==='runcon'?125:1);
   if(name==='chcon'){
    if(options.reference){if(!io.context){try{await io.stat(String(options.reference));}catch(e){return err('failed to get security context of '+q(String(options.reference))+': '+errorReason(e));}}}
    if(!io.execute){let stderr='';for(const path of argv){try{await io.stat(path);stderr+='chcon: SELinux context provider unavailable for '+q(path)+'\n';}catch(e){stderr+='chcon: cannot access '+q(path)+': '+errorReason(e)+'\n';}}return {stdout:'',stderr,status:1};}
   }
   if(name==='runcon'&&!io.execute)return err('runcon may be used only on a SELinux kernel',false,125);
  }
 }
 if(!io.execute)return err('kernel '+(name==='chroot'?'root and inherited exec':name==='setpriv'?'credential and capability': 'namespace and inherited exec')+' provider unavailable',false,name==='chroot'?125:name==='setpriv'?127:1);
 try{return await io.execute({name,options,argv});}catch(e){return err(errorReason(e),false,name==='chroot'?125:1);}
}
