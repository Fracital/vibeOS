// util-linux 2.41.5 misc-utils/logger.c
import type {CommandResult} from "../coreutils/common";
import {getopt,int32,bad,ok,errno,UsageError} from "./getopt";
const help="\nUsage:\n logger [options] [<message>]\n\nEnter messages into the system log.\n\nOptions:\n -i                       log the logger command's PID\n     --id[=<id>]          log the given <id>, or otherwise the PID\n -f, --file <file>        log the contents of this file\n -e, --skip-empty         do not log empty lines when processing files\n     --no-act             do everything except the write the log\n -p, --priority <prio>    mark given message with this priority\n     --octet-count        use rfc6587 octet counting\n     --prio-prefix        look for a prefix on every line read from stdin\n -s, --stderr             output message to standard error as well\n -S, --size <size>        maximum size for a single message\n -t, --tag <tag>          mark every line with this tag\n -n, --server <name>      write to this remote syslog server\n -P, --port <port>        use this port for UDP or TCP connection\n -T, --tcp                use TCP only\n -d, --udp                use UDP only\n     --rfc3164            use the obsolete BSD syslog protocol\n     --rfc5424[=<snip>]   use the syslog protocol (the default for remote);\n                            <snip> can be notime, or notq, and/or nohost\n     --sd-id <id>         rfc5424 structured data ID\n     --sd-param <data>    rfc5424 structured data name=value\n     --msgid <msgid>      set rfc5424 message id field\n -u, --socket <socket>    write to this Unix socket\n     --socket-errors on|off|auto\n                          print connection errors when using Unix sockets\n     --journald[=<file>]  write journald entry\n\n -h, --help               display this help\n -V, --version            display version\n\nFor more details see logger(1).\n";
const facilities:Record<string,number>={kern:0,user:8,mail:16,daemon:24,auth:32,security:32,syslog:40,lpr:48,news:56,uucp:64,cron:72,authpriv:80,ftp:88,local0:128,local1:136,local2:144,local3:152,local4:160,local5:168,local6:176,local7:184};
const levels:Record<string,number>={emerg:0,panic:0,alert:1,crit:2,err:3,error:3,warning:4,warn:4,notice:5,info:6,debug:7};
const decode=(s:string,table:Record<string,number>)=>/^\d+$/.test(s)?Object.values(table).includes(Number(s))?Number(s):-1:table[s.toLowerCase()]??-1;
export function pencode(s:string):number{
 const i=s.indexOf('.'),f=i<0?'user':s.slice(0,i),l=i<0?s:s.slice(i+1),fac=decode(f,facilities),lev=decode(l,levels);
 if(fac<0)throw new UsageError('unknown facility name: '+f);
 if(lev<0)throw new UsageError('unknown priority name: '+l);
 return (fac||8)|lev;
}
export interface LoggerIO{
 readFile(path:string):Promise<Uint8Array>;
 read():Promise<Uint8Array>;
 now():Date;
 hostname():Promise<string|null>;
 login():Promise<string|null>;
 pid():number;
 error(bytes:Uint8Array|string):Promise<void>;
 // Transport must be a guest-owned socket/relay, not browser fetch.
 connect?(target:{server?:string;port?:string;socket:string;type:'tcp'|'udp'|'auto';errors:boolean}):Promise<{send(data:Uint8Array):Promise<void>;close():Promise<void>;tcp:boolean}>;
 journal?(data:Uint8Array):Promise<void>;
}
const enc=new TextEncoder(),dec=new TextDecoder();
const join=(...a:Uint8Array[])=>{const b=new Uint8Array(a.reduce((n,x)=>n+x.length,0));let i=0;for(const x of a){b.set(x,i);i+=x.length;}return b;};
function date3164(d:Date){return ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()]+' '+String(d.getDate()).padStart(2,' ')+ ' '+[d.getHours(),d.getMinutes(),d.getSeconds()].map(n=>String(n).padStart(2,'0')).join(':');}
function date5424(d:Date){const z=-d.getTimezoneOffset(),p=(n:number)=>String(n).padStart(2,'0');return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+'T'+[d.getHours(),d.getMinutes(),d.getSeconds()].map(p).join(':')+'.'+String(d.getMilliseconds()*1000).padStart(6,'0')+(z<0?'-':'+')+p(Math.floor(Math.abs(z)/60))+':'+p(Math.abs(z)%60);}
export async function main(argv:readonly string[],io:LoggerIO):Promise<CommandResult>{
 let priority=13,pid=0,tag:string|undefined,file:string|undefined,server:string|undefined,port:string|undefined,socket='/dev/log',type:'tcp'|'udp'|'auto'='auto',socketErrors='auto',noact=false,stderr=false,octet=false,prioPrefix=false,skip=false,protocol='',withTime=true,withHost=true,withQuality=true,size=1024,msgid='-',journal:string|undefined,args:string[]=[];
 const sd:{id:string;params:string[]}[]=[],r=ok(),err=(s:string,h=false)=>bad('logger',s,h),warn=(s:string)=>{r.stderr+='logger: '+s+'\n';};
 const opts=[{short:'i',long:'i'},{short:'id',long:'id',arg:'optional' as const},{short:'f',long:'file',arg:'required' as const},{short:'e',long:'skip-empty'},{short:'noact',long:'no-act'},{short:'p',long:'priority',arg:'required' as const},{short:'octet',long:'octet-count'},{short:'prefix',long:'prio-prefix'},{short:'s',long:'stderr'},{short:'S',long:'size',arg:'required' as const},{short:'t',long:'tag',arg:'required' as const},{short:'n',long:'server',arg:'required' as const},{short:'P',long:'port',arg:'required' as const},{short:'T',long:'tcp'},{short:'d',long:'udp'},{short:'3164',long:'rfc3164'},{short:'5424',long:'rfc5424',arg:'optional' as const},{short:'sdid',long:'sd-id',arg:'required' as const},{short:'sdparam',long:'sd-param',arg:'required' as const},{short:'msgid',long:'msgid',arg:'required' as const},{short:'u',long:'socket',arg:'required' as const},{short:'sockerr',long:'socket-errors',arg:'required' as const},{short:'journal',long:'journald',arg:'optional' as const}];
 try{const it=getopt(argv,opts,true);for(;;){const n=it.next();if(n.done){args=n.value;break;}const {option:o,value:v,provided}=n.value;switch(o){
 case 'h':return ok(help);case 'V':return ok('logger from util-linux 2.41.5\n');case 'i':pid=io.pid();break;case 'id':pid=provided?int32(v,'failed to parse id'):io.pid();break;case 'f':file=v;break;case 'e':skip=true;break;case 'noact':noact=true;break;case 'p':priority=pencode(v);break;case 'octet':octet=true;break;case 'prefix':prioPrefix=true;break;case 's':stderr=true;break;case 'S':{const m=/^(\d+)([KMGT])?(?:i?B)?$/i.exec(v);if(!m)return err("failed to parse message size: '"+v+"'");size=Number(m[1])*1024**(m[2]?'KMGT'.indexOf(m[2].toUpperCase())+1:0);if(!Number.isSafeInteger(size)||size<1||size>16777216)return err('message size out of range');break;}case 't':tag=v;break;case 'n':server=v;break;case 'P':port=v;break;case 'T':type='tcp';break;case 'd':type='udp';break;case '3164':protocol='3164';break;case '5424':protocol='5424';for(const f of v.split(',').filter(Boolean))if(f==='notime')withTime=withQuality=false;else if(f==='notq')withQuality=false;else if(f==='nohost')withHost=false;else warn('ignoring unknown option argument: '+f);break;case 'msgid':if(v.includes(' '))return err('--msgid cannot contain space');msgid=v;break;case 'sdid':if(!/^(?:timeQuality|origin|meta|[^\s\x00-\x1f[="@]+@\d+(?:\.\d+)*)$/.test(v))return err("invalid structured data ID: '"+v+"'");sd.push({id:v,params:[]});break;case 'sdparam':if(!/^[^=]+="(?:[^"\\\]]|\\[\[\]"\\])*"$/.test(v))return err("invalid structured data parameter: '"+v+"'");if(!sd.length)return err('--sd-id must be specified before --sd-param');sd.at(-1)!.params.push(v);break;case 'u':socket=v;break;case 'sockerr':if(!['on','off','auto'].includes(v))return err("unsupported --socket-errors argument: '"+v+"'");socketErrors=v;break;case 'journal':journal=provided?v:'-';break;
 }}}catch(e){if(e instanceof UsageError)return err(e.message,e.help);throw e;}
 let data:Uint8Array|undefined;if(file!==undefined)try{data=await io.readFile(file);}catch(e){return err('file '+file+': '+errno(e));}
 const readAll=async()=>{const chunks:Uint8Array[]=[];for(;;){const b=await io.read();if(!b.length)break;chunks.push(b);}return join(...chunks);};
 if(journal!==undefined){if(!io.journal)return err('journald transport unavailable');try{await io.journal(journal==='-'?await readAll():await io.readFile(journal));return r;}catch(e){return err('journald entry could not be written: '+errno(e));}}
 if(file!==undefined&&args.length)warn('--file <file> and <message> are mutually exclusive; file is ignored');
 protocol||=server?'5424':'local';tag??=await io.login()??'<someone>';
 if(protocol==='5424'&&enc.encode(tag).length>48)return err("tag '"+tag+"' is too long");
 const host=protocol==='local'||protocol==='5424'&&!withHost?'-':await io.hostname()??'-';
 if(protocol==='5424'&&enc.encode(host).length>255)return err("hostname '"+host+"' is too long");
 if(sd.some(s=>s.id==='timeQuality'))withQuality=false;
 const structured=[...(withQuality?[{id:'timeQuality',params:['tzKnown="1"','isSynced="0"']}]:[]),...sd].filter(s=>s.params.length).map(s=>'['+s.id+' '+s.params.join(' ')+']').join('')||'-';
 let conn:Awaited<ReturnType<NonNullable<LoggerIO['connect']>>>|undefined;
 if(!noact){if(!io.connect)return err('guest syslog socket transport unavailable');try{conn=await io.connect({server,port,socket,type,errors:socketErrors==='on'||socketErrors==='auto'&&stderr});}catch(e){return err('failed to connect to '+(server??socket)+': '+errno(e));}}
 const header=(pri:number,d:Date)=>protocol==='5424'?'<'+pri+'>1 '+(withTime?date5424(d):'-')+' '+host+' '+tag+' '+(pid||'-')+' '+msgid+' '+structured+' ':'<'+pri+'>'+date3164(d)+' '+(protocol==='3164'?host.split('.')[0]+' ':'')+(protocol==='3164'?tag!.slice(0,200):tag)+(pid?'['+pid+']':'')+': ';
 const emit=async(b:Uint8Array,h:string)=>{const payload=join(enc.encode(h),b),framed=octet?join(enc.encode(payload.length+' '),payload):payload;if(conn)await conn.send(conn.tcp&&!octet?join(framed,enc.encode('\n')):framed);if(stderr)await io.error(framed.at(-1)===10?framed:join(framed,enc.encode('\n')));};
 try{
 if(args.length){const h=header(priority,io.now());let buf=new Uint8Array();for(const arg of args){const b=enc.encode(arg);if(buf.length&&buf.length+b.length>=size){await emit(buf,h);buf=new Uint8Array();}if(b.length>size){await emit(b.slice(0,size),h);continue;}buf=buf.length?join(buf,enc.encode(' '),b):b;}if(buf.length)await emit(buf,h);}
 else{
 // Process complete lines and overlong chunks, maintaining stream position.
 const source=data??await readAll();let p=0,current=priority;
 while(p<source.length){let end=source.indexOf(10,p);if(end<0)end=source.length;
  if(prioPrefix&&source[p]===60){const m=/^<(\d{0,3})>/.exec(dec.decode(source.subarray(p,Math.min(end,p+6))));if(m&&Number(m[1])<=191){current=Number(m[1]);if(!(current&~7))current|=priority&~7;p+=m[0].length;}else current=priority;}
  do{const next=Math.min(p+size,end),b=source.subarray(p,next);if(b.length||!skip)await emit(b,header(current,io.now()));p=next;}while(p<end);
  p=end+1;
 }
 }
 }catch(e){r.status=1;warn('send message failed: '+errno(e));}finally{await conn?.close();}
 return r;
}
