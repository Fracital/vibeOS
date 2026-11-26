// procps-ng 4.0.4 src/pgrep.c and local/signals.c (GPL-2.0-or-later).
// Copyright (C) 2009-2023 Craig Small, 2013-2023 Jim Warner,
// 2011-2012 Sami Kerola, 2012 Roberto Polli, 2002-2007 Albert Cahalan,
// 2000 Kjetil Torgrim Homme.
// Real ERE, credentials, process metadata and signal delivery are providers.
import type { CommandResult } from '../coreutils/common';
export interface PgrepProcess {pid:number;ppid:number;pgrp:number;euid:number;ruid:number;rgid:number;sid:number;tgid:number;start:bigint;tty:string;cmd:string;cmdline:string;state:string;elapsed:number;cgroup:string[];sigcatch:bigint}
export interface PgrepIO {
	pid:number;pgrp:number;sid:number;argMax:number;
	processes(threads:boolean):Promise<PgrepProcess[]>;
	uid(name:string):Promise<number|undefined>;gid(name:string):Promise<number|undefined>;
	pidfile(path:string,locked:boolean):Promise<number|undefined>;
	namespace(pid:number):Promise<Record<string,bigint>>;
	// POSIX regcomp(REG_EXTENDED|REG_NOSUB|REG_ICASE), not JS regex semantics.
	regex(pattern:string,ignoreCase:boolean):Promise<(text:string)=>boolean|Promise<boolean>>;
	signal(pid:number,number:number,queue?:number):Promise<void>;
	rtMin:number;rtMax:number;
}
type Program='pgrep'|'pkill';
interface Options {count:boolean;full:boolean;exact:boolean;ignoreCase:boolean;newest:boolean;oldest:boolean;negate:boolean;threads:boolean;echo:boolean;listName:boolean;listFull:boolean;delimiter:string;older:number;signal:number;queue?:number;requireHandler:boolean;ignoreAncestors:boolean;pidfile?:string;lock:boolean;pattern?:string;ppid?:number[];pgrp?:number[];euid?:number[];ruid?:number[];rgid?:number[];sid?:number[];tty?:string[];states?:string;cgroup?:string[];nsPid?:number;nsList:string[];pid?:number[]}
function usage(program:Program,status=0,message=''):CommandResult{
	const specific=program==='pgrep'?` -d, --delimiter <string>  specify output delimiter
 -l, --list-name           list PID and process name
 -a, --list-full           list PID and full command line
 -v, --inverse             negates the matching
 -w, --lightweight         list all TID
`:` -<sig>                    signal to send (either number or name)
 -H, --require-handler     match only if signal handler is present
 -q, --queue <value>       integer value to be sent with the signal
 -e, --echo                display what is killed
`;
	const help=`
Usage:
 ${program} [options] <pattern>

Options:
${specific} -c, --count               count of matching processes
 -f, --full                use full process name to match
 -g, --pgroup <PGID,...>   match listed process group IDs
 -G, --group <GID,...>     match real group IDs
 -i, --ignore-case         match case insensitively
 -n, --newest              select most recently started
 -o, --oldest              select least recently started
 -O, --older <seconds>     select where older than seconds
 -P, --parent <PPID,...>   match only child processes of the given parent
 -s, --session <SID,...>   match session IDs
     --signal <sig>        signal to send (either number or name)
 -t, --terminal <tty,...>  match by controlling terminal
 -u, --euid <ID,...>       match by effective IDs
 -U, --uid <ID,...>        match by real IDs
 -x, --exact               match exactly with the command name
 -F, --pidfile <file>      read PIDs from file
 -L, --logpidfile          fail if PID file is not locked
 -r, --runstates <state>   match runstates [D,S,Z,...]
 -A, --ignore-ancestors    exclude our ancestors from results
 --cgroup <grp,...>        match by cgroup v2 names
 --ns <PID>                match the processes that belong to the same
                           namespace as <pid>
 --nslist <ns,...>         list which namespaces will be considered for
                           the --ns option.
                           Available namespaces: ipc, mnt, net, pid, user, uts

 -h, --help     display this help and exit
 -V, --version  output version information and exit

For more details see pgrep(1).
`;
	return {status,stdout:status?'':help,stderr:status?message+help:message};
}
async function get_our_ancestors(io:PgrepIO):Promise<Set<number>>{
	const result=new Set<number>();let pid=io.pid;
	while(true){const p=(await io.processes(false)).find(p=>p.pid===pid);if(!p||result.has(p.ppid))break;result.add(p.ppid);pid=p.ppid;}
	return result;
}
function strict_atol(str:string):number|undefined{
	if(!/^[+-]?\d*$/.test(str))return undefined;
	const n=BigInt(str.replace(/^[+-]$/,'0')||'0');if(n<=-(1n<<63n)||n>=(1n<<63n)-1n)return undefined;
	return Number(n);
}
function atoi(str:string):number{return Number(BigInt.asIntN(32,BigInt(/^\s*[+-]?\d+/.exec(str)?.[0]??'0')));}
function signal_name_to_number(name:string,io:PgrepIO):number{
	name=name.replace(/^SIG/i,'').toUpperCase();
	const names=['EXIT','HUP','INT','QUIT','ILL','TRAP','ABRT','BUS','FPE','KILL','USR1','SEGV','USR2','PIPE','ALRM','TERM','STKFLT','CHLD','CONT','STOP','TSTP','TTIN','TTOU','URG','XCPU','XFSZ','VTALRM','PROF','WINCH','POLL','PWR','SYS'];
	if(name==='NULL')return 0;if(name==='CLD')return 17;if(name==='IO')return 29;if(name==='IOT')return 6;
	const index=names.indexOf(name);if(index>=0)return index;if(name==='RTMIN')return io.rtMin;
	let offset=0;if(name.startsWith('RTMIN+')){name=name.slice(6);offset=io.rtMin;}
	if(!/^\s*[+-]?\d+$/.test(name))return -1;const value=Number(name)+offset;return value>=0&&value<=io.rtMax?value:-1;
}
function signal_option(argv:string[],io:PgrepIO):number|undefined{
	for(let i=0;i<argv.length;i++){if(!argv[i].startsWith('-'))continue;const sig=signal_name_to_number(argv[i].slice(1),io);if(sig>=0){argv.splice(i,1);return sig;}}
}
function match_numlist(n:number,list:number[]|undefined):boolean{return list===undefined||list.includes(n);}
function match_strlist(n:string,list:string[]|undefined):boolean{return list===undefined||list.includes(n);}
function match_signal_handler(sigcatch:bigint,signal:number):boolean{return signal>=1&&signal<=64&&(sigcatch&(1n<<BigInt(signal-1)))!==0n;}
const namespaces=['ipc','mnt','net','pid','user','uts'];
async function match_ns(io:PgrepIO,pid:number,reference:Record<string,bigint>,nsList:string[]):Promise<boolean>{const actual=await io.namespace(pid);return nsList.every(n=>actual[n]!==undefined&&actual[n]===reference[n]);}
function match_cgroup_list(values:string[],list:string[]):boolean{return list.some(path=>values.some(x=>x.startsWith('0::')&&x.slice(3)===path));}
function is_long_match(s:string|undefined):boolean{return s!==undefined&&new TextEncoder().encode(s).length>15&&!/[|\[]/.test(s);}
class Failure extends Error {status:number;constructor(message:string,status=2){super(message);this.status=status;}}
async function select_procs(o:Options,io:PgrepIO,ancestors:Set<number>):Promise<PgrepProcess[]>{
	let regex:Awaited<ReturnType<PgrepIO['regex']>>|undefined;
	if(o.pattern!==undefined){try{regex=await io.regex(o.exact?'^('+o.pattern+')$':o.pattern,o.ignoreCase);}catch(e){throw new Failure('regex error: '+String((e as Error).message??e));}}
	let reference:Record<string,bigint>|undefined;
	if(o.nsPid){try{reference=await io.namespace(o.nsPid);}catch{throw new Failure('Error reading reference namespace information\n',3);}}
	const result:PgrepProcess[]=[];
	const cmdlen=Math.max(4096,Math.min(131072,io.argMax))-1;
	for(const p of await io.processes(o.threads)){
		if(p.pid===io.pid||ancestors.has(p.pid))continue;
		const saved=result[0];
		let match=!(o.newest&&saved&&p.start<saved.start||o.oldest&&saved&&p.start>saved.start)
			&&match_numlist(p.ppid,o.ppid)&&match_numlist(p.tgid,o.pid)&&match_numlist(p.pgrp,o.pgrp)&&match_numlist(p.euid,o.euid)&&match_numlist(p.ruid,o.ruid)&&match_numlist(p.rgid,o.rgid)&&match_numlist(p.sid,o.sid);
		if(match&&reference){try{match=await match_ns(io,p.pid,reference,o.nsList);}catch{throw new Failure('Unable to read process namespace information',3);}}
		if(match&&o.older&&Math.trunc(p.elapsed)<o.older)match=false;
		if(match&&!match_strlist(p.tty,o.tty))match=false;
		if(match&&o.states!==undefined&&!o.states.includes(p.state))match=false;
		if(match&&o.cgroup&&!match_cgroup_list(p.cgroup,o.cgroup))match=false;
		if(match&&o.requireHandler&&!match_signal_handler(p.sigcatch,o.signal))match=false;
		if(match&&regex)match=await regex((o.full?p.cmdline:p.cmd).slice(0,cmdlen));
		if(match===o.negate)continue;
		if(o.newest||o.oldest){if(saved&&saved.start===p.start&&(o.newest?saved.pid>p.pid:saved.pid<p.pid))continue;result.length=0;}
		result.push(p);
	}
	return result;
}
const longopts:Record<string,string>={signal:'signal','ignore-ancestors':'A','require-handler':'H',count:'c',cgroup:'cgroup',delimiter:'d','list-name':'l','list-full':'a',full:'f',pgroup:'g',group:'G','ignore-case':'i',newest:'n',oldest:'o',older:'O',parent:'P',session:'s',terminal:'t',euid:'u',uid:'U',inverse:'v',lightweight:'w',exact:'x',pidfile:'F',logpidfile:'L',echo:'e',ns:'ns',nslist:'nslist',queue:'q',runstates:'r',help:'h',version:'V'};
export async function main(program:Program,input:readonly string[],io:PgrepIO,env:Record<string,string>={}):Promise<CommandResult>{
	const argv=[...input],o:Options={count:false,full:false,exact:false,ignoreCase:false,newest:false,oldest:false,negate:false,threads:false,echo:false,listName:false,listFull:false,delimiter:'\n',older:0,signal:15,requireHandler:false,ignoreAncestors:false,lock:false,nsList:[...namespaces]};
	if(program==='pkill')o.signal=signal_option(argv,io)??15;
	const operands:string[]=[];let criteria=0,stdout='',stderr='';
	const bad=(s='')=>usage(program,2,s?program+': '+s+'\n':'');
	const error=(s:string,status=2)=>({stdout,stderr:stderr+program+': '+s+'\n',status});
	const tryHelp=(s:string,status=2)=>error(s+`\nTry \`${program} --help' for more information.`,status);
	const shortAllowed=(program==='pkill'?'eq:':'lad:vw')+'LF:cfinoxP:O:AHg:s:u:U:G:t:r:?Vh';
	const takesArg=['signal','cgroup','d','g','G','O','P','s','t','u','U','F','ns','nslist','q','r'];
	const numericList=async(arg:string,kind:string):Promise<number[]>=>{
		if(!arg)throw new Failure('');const values:number[]=[];
		for(const name of arg.split(',')){
			let value=strict_atol(name);
			if(value===undefined&&(kind==='uid'||kind==='gid'))value=await (kind==='uid'?io.uid(name):io.gid(name));
			if(value===undefined)throw new Failure((kind==='uid'?'invalid user name: ':kind==='gid'?'invalid group name: ':kind==='pgrp'?'invalid process group: ':kind==='sid'?'invalid session id: ':'not a number: ')+name);
			values.push(value===0&&kind==='pgrp'?io.pgrp:value===0&&kind==='sid'?io.sid:value);
		}
		return values;
	};
	const strList=(arg:string)=>{if(!arg)throw new Failure('');return arg.split(',');};
	try{
		for(let i=0;i<argv.length;i++){
			const arg=argv[i];if(arg==='--'){operands.push(...argv.slice(i+1));break;}if(arg==='-'||!arg.startsWith('-')){operands.push(arg);if(env.POSIXLY_CORRECT!==undefined){operands.push(...argv.slice(i+1));break;}continue;}
			let options:string[],optarg:string|undefined,longName:string|undefined;
			if(arg.startsWith('--')){const eq=arg.indexOf('='),name=arg.slice(2,eq<0?undefined:eq),matches=Object.keys(longopts).filter(k=>k.startsWith(name));longName=matches.includes(name)?name:matches.length===1?matches[0]:undefined;if(!longName)return bad(matches.length?`option '${arg}' is ambiguous; possibilities: ${matches.map(k=>"'--"+k+"'").join(' ')}`:`unrecognized option '${arg}'`);options=[longopts[longName]];if(takesArg.includes(options[0])){optarg=eq>=0?arg.slice(eq+1):argv[++i];if(optarg===undefined)return bad(`option '--${longName}' requires an argument`);}else if(eq>=0)return bad(`option '--${longName}' doesn't allow an argument`);}else options=[...arg.slice(1)];
			for(let j=0;j<options.length;j++){
				const c=options[j];if(!longName&&!shortAllowed.includes(c))return bad(`invalid option -- '${c}'`);
				if(!longName&&takesArg.includes(c)){optarg=options.slice(j+1).join('')||argv[++i];options.length=j+1;if(optarg===undefined)return bad(`option requires an argument -- '${c}'`);}
				switch(c){
					case 'signal':o.signal=signal_name_to_number(optarg!,io);if(o.signal<0){if(/^\d/.test(optarg!))o.signal=atoi(optarg!);else return usage(program,2,`Unknown signal "${optarg}".`);}break;
					case 'e':o.echo=true;break;case 'F':o.pidfile=optarg;criteria++;break;case 'G':o.rgid=await numericList(optarg!,'gid');criteria++;break;case 'L':o.lock=true;break;case 'P':o.ppid=await numericList(optarg!,'num');criteria++;break;case 'U':o.ruid=await numericList(optarg!,'uid');criteria++;break;
					case 'V':return {stdout:program+' from procps-ng 4.0.4\n',stderr:'',status:0};case 'c':o.count=true;break;case 'd':o.delimiter=optarg!;break;case 'f':o.full=true;break;case 'g':o.pgrp=await numericList(optarg!,'pgrp');criteria++;break;case 'i':if(o.ignoreCase)return usage(program);o.ignoreCase=true;break;case 'l':o.listName=true;break;case 'a':o.listFull=true;break;case 'A':o.ignoreAncestors=true;break;
					case 'n':case 'o':case 'v':if(o.oldest||o.negate||o.newest)return bad();if(c==='v')o.negate=true;else {o.newest=c==='n';o.oldest=c==='o';criteria++;}break;
					case 'O':o.older=atoi(optarg!);criteria++;break;case 's':o.sid=await numericList(optarg!,'sid');criteria++;break;case 't':o.tty=strList(optarg!);criteria++;break;case 'u':o.euid=await numericList(optarg!,'uid');criteria++;break;case 'w':o.threads=true;break;case 'x':o.exact=true;break;
					case 'ns':o.nsPid=atoi(optarg!);if(o.nsPid===0)o.states=optarg;criteria++;break;case 'r':o.states=optarg;criteria++;break;
					case 'nslist':{const list=strList(optarg!);if(list.some(x=>!namespaces.includes(x)))return {stdout:'',stderr:'',status:2};o.nsList=list.slice(-1);break;}
					case 'q':o.queue=atoi(optarg!);break;case 'cgroup':o.cgroup=strList(optarg!);criteria++;break;case 'H':o.requireHandler=true;criteria++;break;case 'h':return usage(program);case '?':return bad();
				}
			}
		}
		if(o.lock&&o.pidfile===undefined)return tryHelp('-L without -F makes no sense');
		if(o.pidfile!==undefined){const pid=await io.pidfile(o.pidfile,o.lock);if(!pid)return tryHelp('pidfile not valid',1);o.pid=[pid];}
		if(operands.length===1)o.pattern=operands[0];else if(operands.length>1)return tryHelp('only one pattern can be provided');else if(criteria===0)return tryHelp('no matching criteria specified');
		const found=await select_procs(o,io,o.ignoreAncestors?await get_our_ancestors(io):new Set());
		if(!found.length&&!o.full&&is_long_match(o.pattern))stderr+=`${program}: pattern that searches for process name longer than 15 characters will result in zero matches\nTry \`${program} -f' option to match against the complete command line.\n`;
		if(program==='pgrep'){
			if(o.count)stdout=found.length+'\n';else if(found.length)stdout=found.map(p=>String(p.pid)+(o.listName||o.listFull?' '+(o.listFull?p.cmdline:p.cmd):'')).join(o.delimiter)+'\n';
			return {stdout,stderr,status:found.length?0:1};
		}
		let killed=0;
		for(const p of found){try{await io.signal(p.pid,o.signal,o.queue);killed++;if(o.echo)stdout+=`${p.cmd} killed (pid ${p.pid})\n`;}catch(e){const code=(e as {code?:string})?.code;if(code!=='ESRCH')stderr+=`${program}: killing pid ${p.pid} failed: ${code==='EPERM'?'Operation not permitted':code==='EINVAL'?'Invalid argument':String((e as Error).message??e)}\n`;}}
		if(o.count)stdout+=found.length+'\n';return {stdout,stderr,status:killed?0:1};
	}catch(e){if(e instanceof Failure)return e.message?error(e.message,e.status):bad();return error(String((e as Error).message??e),3);}
}
