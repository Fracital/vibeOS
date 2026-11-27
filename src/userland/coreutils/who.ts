// GNU coreutils 9.7 src/who.c. GPL-3.0-or-later.
// Copyright (C) 1992-2025 Free Software Foundation, Inc.
import {quote,type CommandResult} from './common';
import {parseOptions,success,failure,forcedQuote,errorReason,type Spec} from './standard-options';
import {UTMP_FILE,isUserProcess,extract_trimmed_name,BOOT_TIME,NEW_TIME,INIT_PROCESS,LOGIN_PROCESS,DEAD_PROCESS,RUN_LVL,pad2,ttyPath,hostString,type UtmpEntry,type LoginIO} from './readutmp';
interface Flags {lookup:boolean;quick:boolean;short:boolean;idle:boolean;heading:boolean;mesg:boolean;exit:boolean;boot:boolean;dead:boolean;login:boolean;init:boolean;clock:boolean;runlevel:boolean;users:boolean;mine:boolean;assumptions:boolean}
function idle_string(when:number,boot:number,now:number):string{
 const elapsed=now-when;
 if(boot<when&&when<=now&&elapsed<86400){if(elapsed<60)return '  .  ';return pad2(Math.floor(elapsed/3600))+':'+pad2(Math.floor(elapsed%3600/60));}
 return ' old ';
}
function print_line(o:Flags,io:LoginIO,user:string,mesg:string,line:string,time:string,idle:string,pid:string,comment:string,exit:string):string{
 return (user.padEnd(8)+(o.mesg?' '+mesg:'')+' '+line.padEnd(12)+' '+time.padEnd(io.timeWidth)+(o.idle&&!o.short?' '+idle.padEnd(6):'')+(!o.short?' '+pid.padStart(10):'')+' '+comment.padEnd(8)+(o.exit?' '+exit.padEnd(12):'')).replace(/ +$/,'')+'\n';
}
async function print_user(u:UtmpEntry,boot:number,o:Flags,io:LoginIO):Promise<string>{
 let mesg='?',last=0;
 try{const st=await io.ttyStat(ttyPath(u.line)),group=await io.ttyGroup();mesg=group!==null&&st.gid===group&&(st.mode&0o020)?'+':'-';last=st.atime;}catch{/* missing tty */}
 const idle=last?idle_string(last,boot,io.now()):'  ?';
 const host=await hostString(u.host,o.lookup,io);
 return print_line(o,io,u.user,mesg,u.line,io.timeString(u.time),idle,String(u.pid),host?'('+host+')':'','');
}
function print_boottime(u:UtmpEntry,o:Flags,io:LoginIO):string{return print_line(o,io,'',' ','system boot',io.timeString(u.time),'','','','');}
function make_id_equals_comment(u:UtmpEntry):string{return 'id='+u.id;}
function print_deadprocs(u:UtmpEntry,o:Flags,io:LoginIO):string{return print_line(o,io,'',' ',u.line,io.timeString(u.time),'',String(u.pid),make_id_equals_comment(u),'term='+u.termination+' exit='+u.exit);}
function print_login(u:UtmpEntry,o:Flags,io:LoginIO):string{return print_line(o,io,'LOGIN',' ',u.line,io.timeString(u.time),'',String(u.pid),make_id_equals_comment(u),'');}
function print_initspawn(u:UtmpEntry,o:Flags,io:LoginIO):string{return print_line(o,io,'',' ',u.line,io.timeString(u.time),'',String(u.pid),make_id_equals_comment(u),'');}
function print_clockchange(u:UtmpEntry,o:Flags,io:LoginIO):string{return print_line(o,io,'',' ','clock change',io.timeString(u.time),'','','','');}
function print_runlevel(u:UtmpEntry,o:Flags,io:LoginIO):string{
 const last=Math.trunc(u.pid/256)&255,curr=u.pid&255;
 return print_line(o,io,'',' ','run-level '+String.fromCharCode(curr),io.timeString(u.time),'','',last>=32&&last<=126?'last='+String.fromCharCode(last===78?83:last):'','');
}
function list_entries_who(entries:UtmpEntry[]):string{
 const names=entries.filter(isUserProcess).map(extract_trimmed_name);
 return names.join(' ')+'\n# users='+names.length+'\n';
}
async function scan_entries(entries:UtmpEntry[],o:Flags,io:LoginIO):Promise<string>{
 let result=o.heading?print_line(o,io,'NAME',' ','LINE','TIME','IDLE','PID','COMMENT','EXIT'):'',boot=-Infinity,tty:string|null=null;
 if(o.mine){tty=await io.ttyname();if(!tty)return result;tty=tty.replace(/^\/dev\//,'');}
 for(const u of entries){
  if(!o.mine||u.line.endsWith(tty!)){
   if(o.users&&isUserProcess(u))result+=await print_user(u,boot,o,io);
   else if(o.runlevel&&u.type===RUN_LVL)result+=print_runlevel(u,o,io);
   else if(o.boot&&u.type===BOOT_TIME)result+=print_boottime(u,o,io);
   else if(o.clock&&u.type===NEW_TIME)result+=print_clockchange(u,o,io);
   else if(o.init&&u.type===INIT_PROCESS)result+=print_initspawn(u,o,io);
   else if(o.login&&u.type===LOGIN_PROCESS)result+=print_login(u,o,io);
   else if(o.dead&&u.type===DEAD_PROCESS)result+=print_deadprocs(u,o,io);
  }
  if(u.type===BOOT_TIME)boot=u.time;
 }
 return result;
}
const usage=()=>"Usage: who [OPTION]... [ FILE | ARG1 ARG2 ]\nPrint information about users who are currently logged in.\n\n  -a, --all         same as -b -d --login -p -r -t -T -u\n  -b, --boot        time of last system boot\n  -d, --dead        print dead processes\n  -H, --heading     print line of column headings\n  -l, --login       print system login processes\n      --lookup      attempt to canonicalize hostnames via DNS\n  -m                only hostname and user associated with stdin\n  -p, --process     print active processes spawned by init\n  -q, --count       all login names and number of users logged on\n  -r, --runlevel    print current runlevel\n  -s, --short       print only name, line, and time (default)\n  -t, --time        print last system clock change\n  -T, -w, --mesg    add user's message status as +, - or ?\n  -u, --users       list users logged in\n      --message     same as -T\n      --writable    same as -T\n      --help        display this help and exit\n      --version     output version information and exit\n\nIf FILE is not specified, use /var/run/utmp.  /var/log/wtmp as FILE is common.\nIf ARG1 ARG2 given, -m presumed: 'am i' or 'mom likes' are usual.\n\nGNU coreutils online help: <https://www.gnu.org/software/coreutils/>\nReport any translation bugs to <https://translationproject.org/team/>\nFull documentation <https://www.gnu.org/software/coreutils/who>\nor available locally via: info '(coreutils) who invocation'\n";
export async function main(args:readonly string[],io:LoginIO,env:Record<string,string>={}):Promise<CommandResult>{
 const o:Flags={lookup:false,quick:false,short:false,idle:false,heading:false,mesg:false,exit:false,boot:false,dead:false,login:false,init:false,clock:false,runlevel:false,users:false,mine:false,assumptions:true};
 const flag=(long:string,short:string|undefined,apply:()=>void,hidden=false):Spec=>({long,short,apply,hidden});
 const a=parseOptions('who',args,usage,'Joseph Arceneaux, David MacKenzie, and Michael Stone',[
 flag('all','a',()=>{o.boot=o.dead=o.login=o.init=o.runlevel=o.clock=o.users=o.mesg=o.idle=o.exit=true;o.assumptions=false;}),
 flag('boot','b',()=>{o.boot=true;o.assumptions=false;}),
 flag('count','q',()=>{o.quick=true;}),
 flag('dead','d',()=>{o.dead=o.idle=o.exit=true;o.assumptions=false;}),
 flag('heading','H',()=>{o.heading=true;}),
 flag('login','l',()=>{o.login=o.idle=true;o.assumptions=false;}),
 flag('lookup',undefined,()=>{o.lookup=true;}),
 flag('message',undefined,()=>{o.mesg=true;}),
 flag('mesg','T',()=>{o.mesg=true;}),
 flag('my-line','m',()=>{o.mine=true;},true),
 flag('process','p',()=>{o.init=true;o.assumptions=false;}),
 flag('runlevel','r',()=>{o.runlevel=o.idle=true;o.assumptions=false;}),
 flag('short','s',()=>{o.short=true;}),
 flag('time','t',()=>{o.clock=true;o.assumptions=false;}),
 flag('users','u',()=>{o.users=o.idle=true;o.assumptions=false;}),
 flag('writable','w',()=>{o.mesg=true;}),
 ],env);
 if(!Array.isArray(a))return a;
 if(a.length>2)return failure('who','extra operand '+forcedQuote(a[2]),true);
 if(a.length===2)o.mine=true;
 if(o.assumptions)o.users=o.short=true;
 if(o.exit)o.short=false;
 const path=a.length===1?a[0]:UTMP_FILE;
 try{const entries=await io.readUtmp(path,a.length!==1);return success(o.quick?list_entries_who(entries):await scan_entries(entries,o,io));}
 catch(e){return failure('who',quote(path)+': '+errorReason(e));}
}
