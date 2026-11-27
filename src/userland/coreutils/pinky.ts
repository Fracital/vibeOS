// GNU coreutils 9.7 src/pinky.c. GPL-3.0-or-later.
// Copyright (C) 1992-2025 Free Software Foundation, Inc.
import {quote,type CommandResult} from './common';
import {parseOptions,success,failure,errorReason,type Spec} from './standard-options';
import {UTMP_FILE,isUserProcess,pad2,ttyPath,hostString,type UtmpEntry,type LoginIO} from './readutmp';
export interface Passwd {name:string;gecos:string;home:string;shell:string}
export interface PinkyIO extends LoginIO {passwd(name:string):Promise<Passwd|null>;readText(path:string):Promise<string>}
interface Flags {idle:boolean;heading:boolean;full:boolean;project:boolean;plan:boolean;home:boolean;short:boolean;lookup:boolean;where:boolean}
function create_fullname(gecos:string,user:string):string{return gecos.split(',')[0].replace(/&/g,user.replace(/^[a-z]/,c=>c.toUpperCase()));}
function idle_string(when:number,now:number):string{
 const seconds=now-when;if(seconds<60)return '     ';
 if(seconds<86400)return pad2(Math.floor(seconds/3600))+':'+pad2(Math.floor(seconds%3600/60));
 return Math.floor(seconds/86400)+'d';
}
async function print_entry(u:UtmpEntry,o:Flags,io:PinkyIO):Promise<string>{
 let mesg='?',last=0;try{const st=await io.ttyStat(ttyPath(u.line));mesg=st.mode&0o020?' ':'*';last=st.atime;}catch{}
 let s=u.user.padEnd(8);
 if(o.full){const pw=await io.passwd(u.user);s+=' '+(pw?create_fullname(pw.gecos,pw.name).slice(0,19).padEnd(19):'        ???'.padStart(19));}
 s+=' '+mesg+u.line.padEnd(8);
 if(o.idle)s+=' '+(last?idle_string(last,io.now()):'?????').padEnd(6);
 s+=' '+io.timeString(u.time);
 if(o.where&&u.host)s+=' '+await hostString(u.host,o.lookup,io);
 return s+'\n';
}
async function print_long_entry(name:string,o:Flags,io:PinkyIO):Promise<string>{
 const pw=await io.passwd(name);let s='Login name: '+name.padEnd(28)+'In real life: ';
 if(!pw)return s+' ???\n';
 s+=' '+create_fullname(pw.gecos,pw.name)+'\n';
 if(o.home)s+='Directory: '+pw.home.padEnd(29)+'Shell:  '+pw.shell+'\n';
 if(o.project)try{s+='Project: '+await io.readText(pw.home+'/.project');}catch{}
 if(o.plan)try{s+='Plan:\n'+await io.readText(pw.home+'/.plan');}catch{}
 return s+'\n';
}
function print_heading(o:Flags,io:PinkyIO):string{return 'Login'.padEnd(8)+(o.full?' '+'Name'.padEnd(19):'')+' '+' TTY'.padEnd(9)+(o.idle?' '+'Idle'.padEnd(6):'')+' '+'When'.padEnd(io.timeWidth)+(o.where?' Where':'')+'\n';}
async function scan_entries(entries:UtmpEntry[],names:string[],o:Flags,io:PinkyIO):Promise<string>{
 let s=o.heading?print_heading(o,io):'';
 for(const u of entries)if(isUserProcess(u)&&(!names.length||names.includes(u.user)))s+=await print_entry(u,o,io);
 return s;
}
const usage=()=>"Usage: pinky [OPTION]... [USER]...\n\n  -l              produce long format output for the specified USERs\n  -b              omit the user's home directory and shell in long format\n  -h              omit the user's project file in long format\n  -p              omit the user's plan file in long format\n  -s              do short format output, this is the default\n  -f              omit the line of column headings in short format\n  -w              omit the user's full name in short format\n  -i              omit the user's full name and remote host in short format\n  -q              omit the user's full name, remote host and idle time\n                  in short format\n      --lookup    attempt to canonicalize hostnames via DNS\n      --help        display this help and exit\n      --version     output version information and exit\n\nA lightweight 'finger' program;  print user information.\nThe utmp file will be /var/run/utmp.\n\nGNU coreutils online help: <https://www.gnu.org/software/coreutils/>\nReport any translation bugs to <https://translationproject.org/team/>\nFull documentation <https://www.gnu.org/software/coreutils/pinky>\nor available locally via: info '(coreutils) pinky invocation'\n";
export async function main(args:readonly string[],io:PinkyIO,env:Record<string,string>={}):Promise<CommandResult>{
 const o:Flags={idle:true,heading:true,full:true,project:true,plan:true,home:true,short:true,lookup:false,where:true};
 const flag=(short:string,apply:()=>void):Spec=>({long:short,short,apply,hidden:true});
 const a=parseOptions('pinky',args,usage,'Joseph Arceneaux, David MacKenzie, and Kaveh Ghazi',[
 flag('s',()=>{o.short=true;}),flag('l',()=>{o.short=false;}),flag('f',()=>{o.heading=false;}),
 flag('w',()=>{o.full=false;}),flag('i',()=>{o.full=o.where=false;}),flag('q',()=>{o.full=o.where=o.idle=false;}),
 flag('h',()=>{o.project=false;}),flag('p',()=>{o.plan=false;}),flag('b',()=>{o.home=false;}),
 {long:'lookup',apply:()=>{o.lookup=true;}},
 ],env);
 if(!Array.isArray(a))return a;
 if(!o.short&&!a.length)return failure('pinky','no username specified; at least one must be specified when using -l',true);
 try{
  if(o.short)return success(await scan_entries(await io.readUtmp(UTMP_FILE,false),a,o,io));
  let s='';for(const name of a)s+=await print_long_entry(name,o,io);return success(s);
 }catch(e){return failure('pinky',quote(UTMP_FILE)+': '+errorReason(e));}
}
