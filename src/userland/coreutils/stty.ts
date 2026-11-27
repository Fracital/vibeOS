// GNU coreutils 9.7 src/stty.c. GPL-3.0-or-later.
// Linux termios layout as published by kernel-tty.mjs.
import {commandUsage} from '../command-usage';
import {forcedQuote,success,failure,errorReason} from './standard-options';
import type {CommandResult} from './common';
export interface SttyIO {ioctl(request:number,bytes?:Uint8Array):Promise<Uint8Array>}
const flags:Record<string,[number,number,number?]>={};
for(const [offset,names] of [[0,'ignbrk brkint ignpar parmrk inpck istrip inlcr igncr icrnl iuclc ixon ixany ixoff imaxbel iutf8'],[4,'opost olcuc onlcr ocrnl onocr onlret ofill ofdel'],[12,'isig icanon xcase echo echoe echok echonl noflsh tostop echoctl echoprt echoke flusho _ pendin iexten extproc']] as const)names.split(' ').forEach((n,i)=>flags[n]=[offset,2**i]);
Object.assign(flags,{cstopb:[8,0o100],cread:[8,0o200],parenb:[8,0o400],parodd:[8,0o1000],hupcl:[8,0o2000],clocal:[8,0o4000],cmspar:[8,0x40000000],crtscts:[8,0x80000000]});
for(let i=0;i<4;i++)flags['cs'+(5+i)]=[8,i<<4,0o60];
for(const [name,shift,max] of [['nl',8,1],['cr',9,3],['tab',11,3],['bs',13,1],['vt',14,1],['ff',15,1]] as const)for(let i=0;i<=max;i++)flags[name+i]=[4,i<<shift,max<<shift];
const controls:Record<string,number>={intr:0,quit:1,erase:2,kill:3,eof:4,time:5,min:6,swtch:7,start:8,stop:9,susp:10,eol:11,rprnt:12,discard:13,werase:14,lnext:15,eol2:16};
const baud=[0,50,75,110,134,150,200,300,600,1200,1800,2400,4800,9600,19200,38400,57600,115200,230400,460800,500000,576000,921600,1000000,1152000,1500000,2000000,2500000,3000000,3500000,4000000];
const speedCode=(n:number)=>n<16?n:4096+n-15;
const speedValue=(n:number)=>baud[n>=4097?n-4096+15:n]??0;
const q=forcedQuote;
const bad=(s:string)=>failure('stty',s,true);
const visible=(c:number)=>c===0?'<undef>':c===127?'^?':c<32?'^'+String.fromCharCode(c+64):c<127?String.fromCharCode(c):'M-'+visible(c-128);
export async function main(args:string[],io:SttyIO):Promise<CommandResult>{
 let all=false,save=false;const a:string[]=[];
 for(const v of args){if(v==='--help'||v==='--version')return success(commandUsage.stty[v==='--help'?'help':'version']);if(v==='-a'||v==='--all')all=true;else if(v==='-g'||v==='--save')save=true;else if(v==='-F'||v.startsWith('-F')||v.startsWith('--file'))return failure('stty','named terminal device provider unavailable');else a.push(v);}
 if(all&&save)return failure('stty','the options for verbose and stty-readable output styles are\nmutually exclusive');
 if((all||save)&&a.length)return failure('stty','when specifying an output style, modes may not be set');
 try{
  const b=await io.ioctl(0x5401);if(b.length!==60)throw Error('invalid termios response');const v=new DataView(b.buffer,b.byteOffset,b.byteLength);
  const get=(o:number)=>v.getUint32(o,true),set=(o:number,n:number)=>v.setUint32(o,n>>>0,true);
  const enabled=(n:string)=>{const [o,x,m]=flags[n];return ((get(o)&(m??x))>>>0)===(x>>>0);};
  const flag=(n:string,on:boolean)=>{const [o,x,m]=flags[n];set(o,(get(o)&~(m??x))|(on?x:0));};
  const speed=()=>speedValue(get(8)&0x100f),win=async()=>{const w=await io.ioctl(0x5413);if(w.length!==8)throw Error('invalid winsize');return new DataView(w.buffer,w.byteOffset,w.byteLength);};
  const fmt=(names:string)=>names.split(' ').map(n=>enabled(n)?n:'-'+n).join(' ');
  const wrap=(items:string[])=>{let s='',line='';for(const x of items){if(line.length+x.length+1>80){s+=line+'\n';line='';}line+=(line?' ':'')+x;}return s+line+'\n';};
  if(save)return success([...Array.from({length:4},(_,i)=>get(i*4)),...b.slice(17,49)].map(x=>x.toString(16)).join(':')+'\n');
  if(all){const w=await win();let out='speed '+speed()+' baud; rows '+w.getUint16(0,true)+'; columns '+w.getUint16(2,true)+'; line = '+b[16]+';\n';
   out+=wrap('intr quit erase kill eof eol eol2 swtch start stop susp rprnt werase lnext discard min time'.split(' ').map(n=>n+' = '+(['min','time'].includes(n)?b[17+controls[n]]:visible(b[17+controls[n]]))+';'));
   out+=fmt('parenb parodd cmspar')+' '+['cs5','cs6','cs7','cs8'].find(enabled)+' '+fmt('hupcl cstopb cread clocal crtscts')+'\n';
   out+=wrap('ignbrk brkint ignpar parmrk inpck istrip inlcr igncr icrnl ixon ixoff iuclc ixany imaxbel iutf8'.split(' ').map(n=>enabled(n)?n:'-'+n));
   out+=fmt('opost olcuc ocrnl onlcr onocr onlret ofill ofdel')+' '+['nl','cr','tab','bs','vt','ff'].map(n=>Object.keys(flags).find(k=>k.startsWith(n)&&/^\d$/.test(k.slice(n.length))&&enabled(k))).join(' ')+'\n';
   out+=wrap('isig icanon iexten echo echoe echok echonl noflsh xcase tostop echoprt echoctl echoke flusho extproc'.split(' ').map(n=>enabled(n)?n:'-'+n));return success(out);
  }
  if(!a.length){const changed=['brkint','imaxbel'].filter(n=>!enabled(n)).map(n=>'-'+n);if(enabled('iutf8'))changed.push('iutf8');return success('speed '+speed()+' baud; line = '+b[16]+';\n'+(changed.length?changed.join(' ')+'\n':''));}
  let changed=false,w:DataView|undefined,stdout='';
  for(let i=0;i<a.length;i++){let n=a[i],on=true;if(n.startsWith('-')){on=false;n=n.slice(1);}
   if(n==='speed'||n==='size'){if(!on)return bad('invalid argument '+q(a[i]));if(n==='speed')stdout+=speed()+'\n';else {const w=await win();stdout+=w.getUint16(0,true)+' '+w.getUint16(2,true)+'\n';}continue;}
   if(n==='rows'||n==='cols'||n==='columns'||n==='line'){const val=a[++i];if(!/^\d+$/.test(val??'')||Number(val)>65535)return bad('invalid integer argument '+q(val??''));if(n==='line'){b[16]=Number(val);changed=true;}else{w??=await win();w.setUint16(n==='rows'?0:2,Number(val),true);}continue;}
   if(n in controls){const val=a[++i];if(val===undefined)return bad('missing argument to '+q(n));let c=val==='undef'||val==='^-'?0:val==='^?'?127:/^\^.$/.test(val)?val.charCodeAt(1)&31:val.length===1?val.charCodeAt(0):/^\d+$/.test(val)?Number(val):NaN;if(['min','time'].includes(n))c=Number(val);if(!Number.isInteger(c)||c<0||c>255)return bad('invalid integer argument '+q(val));b[17+controls[n]]=c;changed=true;continue;}
   if(n==='raw'||n==='cooked'){const raw=n==='raw'?on:!on;if(raw){set(0,0);flag('opost',false);flag('isig',false);flag('icanon',false);b[22]=0;b[23]=1;}else{flag('brkint',true);flag('icrnl',true);flag('ixon',true);flag('opost',true);flag('isig',true);flag('icanon',true);b[22]=0;b[23]=1;}changed=true;continue;}
   if(n==='cbreak'){flag('icanon',!on);changed=true;continue;}
   if(n==='sane'&&on){set(0,0o2402);set(4,5);set(12,0o105073);b.set(Uint8Array.from([3,28,127,21,4,0,1,0,17,19,26,0,18,15,23,22,0]),17);changed=true;continue;}
   if(n==='ispeed'||n==='ospeed'||/^\d+$/.test(n)){const val=n==='ispeed'||n==='ospeed'?a[++i]:n;const idx=baud.indexOf(Number(val));if(idx<0||val===undefined)return bad('invalid argument '+q(val??n));const code=speedCode(idx);if(n!=='ospeed')set(52,code);if(n!=='ispeed'){set(56,code);set(8,(get(8)&~0x100f)|code);}changed=true;continue;}
   if(/^(?:[0-9a-f]+:){35}[0-9a-f]+$/i.test(n)){const values=n.split(':').map(x=>parseInt(x,16));for(let k=0;k<4;k++)set(k*4,values[k]);b.set(values.slice(4),17);changed=true;continue;}
   const aliases:Record<string,string>={hup:'hupcl',tandem:'ixoff',crterase:'echoe',ctlecho:'echoctl',crtkill:'echoke',prterase:'echoprt'};n=aliases[n]??n;
   if(!Object.hasOwn(flags,n)||(!on&&flags[n][2]!==undefined))return bad('invalid argument '+q(a[i]));flag(n,on);changed=true;
  }
  if(changed)await io.ioctl(0x5402,b);if(w)await io.ioctl(0x5414,new Uint8Array(w.buffer,w.byteOffset,w.byteLength));return success(stdout);
 }catch(e){return failure('stty',"'standard input': "+errorReason(e));}
}
