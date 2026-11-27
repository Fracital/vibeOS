// GNU coreutils 9.7 src/digest.c (GPL-3.0-or-later).
// Copyright (C) 1995-2025 Free Software Foundation, Inc. Ulrich Drepper.
import {ancillary,quote,reasons,version,type CommandResult} from './common';
import {bits,createDigest,type Algorithm,type Digest} from './digest-stream';
export interface DigestFile {read(n:number):Promise<Uint8Array>;close():Promise<void>}
export interface DigestIO {stdin:DigestFile;open(path:string):Promise<DigestFile>;write(bytes:Uint8Array|string):Promise<void>}
type Program='sha224sum'|'sha384sum'|'sha512sum'|'b2sum'|'cksum'|'md5sum'|'sha1sum'|'sha256sum';
const tags:Record<Algorithm,string>={bsd:'BSD',sysv:'SYSV',crc:'CRC',crc32b:'CRC32B',md5:'MD5',sha1:'SHA1',sha224:'SHA224',sha256:'SHA256',sha384:'SHA384',sha512:'SHA512',blake2b:'BLAKE2b',sm3:'SM3'};
const algos=Object.keys(bits) as Algorithm[];
const legacy=(a:Algorithm)=>bits[a]<=32;
const defaultAlgo=(p:Program):Algorithm=>p==='b2sum'?'blake2b':p==='cksum'?'crc':p.slice(0,-3) as Algorithm;
const hex=(b:Uint8Array)=>Array.from(b,n=>n.toString(16).padStart(2,'0')).join('');
const base64=(b:Uint8Array)=>btoa(Array.from(b,n=>String.fromCharCode(n)).join(''));
const problem=(s:string)=>/[\\\n\r]/.test(s);
const escape=(s:string)=>s.replace(/\\/g,'\\\\').replace(/\n/g,'\\n').replace(/\r/g,'\\r');
function unescape(s:string):string|undefined{
 let result='';for(let i=0;i<s.length;i++){const c=s[i];if(c==='\0')return;if(c!=='\\'){result+=c;continue;}const next=s[++i];if(next==='n')result+='\n';else if(next==='r')result+='\r';else if(next==='\\')result+='\\';else return;}return result;
}
const q=(s:string)=>quote(s)===s?"'"+s+"'":quote(s);
const errorCode=(e:unknown)=>(e as {code?:string})?.code??'EIO';
const errorReason=(e:unknown)=>({...reasons,EISDIR:'Is a directory',EBADF:'Bad file descriptor',EPIPE:'Broken pipe'}[errorCode(e)]??String((e as Error).message??e));
interface Options {program:Program;algo:Algorithm;specified:boolean;length:number;check:boolean;binary:number;tag:number;zero:boolean;raw:boolean;base64:boolean;debug:boolean;ignoreMissing:boolean;statusOnly:boolean;warn:boolean;quiet:boolean;strict:boolean}
function usage(p:Program):string{
 const a=defaultAlgo(p),ck=p==='cksum',bl=p==='b2sum';
 const ref=a==='sha224'?'RFC 3874':bl?'RFC 7693':a==='md5'?'RFC 1321':a==='sha1'?'FIPS-180-1':'FIPS-180-2';
 let s='Usage: '+p+' [OPTION]... [FILE]...\n'+(ck?'Print or verify checksums.\nBy default use the 32 bit CRC algorithm.\n':'Print or check '+tags[a]+' ('+bits[a]+'-bit) checksums.\n')+'\nWith no FILE, or when FILE is -, read standard input.\n';
 if(ck||bl)s+='\nMandatory arguments to long options are mandatory for short options too.\n';
 s+=ck?'  -a, --algorithm=TYPE  select the digest type to use.  See DIGEST below\n      --base64          emit base64-encoded digests, not hexadecimal\n':'  -b, --binary          read in binary mode\n';
 s+='  -c, --check           read checksums from the FILEs and check them\n';
 if(ck||bl)s+='  -l, --length=BITS     digest length in bits; must not exceed the max for\n                          the blake2 algorithm and must be a multiple of 8\n';
 s+=ck?'      --raw             emit a raw binary digest, not hexadecimal\n      --tag             create a BSD-style checksum (the default)\n      --untagged        create a reversed style checksum, without digest type\n':'      --tag             create a BSD-style checksum\n  -t, --text            read in text mode (default)\n';
 s+='  -z, --zero            end each output line with NUL, not newline,\n                          and disable file name escaping\n\nThe following five options are useful only when verifying checksums:\n      --ignore-missing  don\'t fail or report status for missing files\n      --quiet           don\'t print OK for each successfully verified file\n      --status          don\'t output anything, status code shows success\n      --strict          exit non-zero for improperly formatted checksum lines\n  -w, --warn            warn about improperly formatted checksum lines\n\n';
 if(ck)s+='      --debug           indicate which implementation used\n';
 const anc=ancillary(p);const cut=anc.indexOf('\nGNU coreutils');
 s+=anc.slice(0,cut);
 if(ck)s+='\nDIGEST determines the digest algorithm and default output format:\n  sysv      (equivalent to sum -s)\n  bsd       (equivalent to sum -r)\n  crc       (equivalent to cksum)\n  crc32b    (only available through cksum)\n  md5       (equivalent to md5sum)\n  sha1      (equivalent to sha1sum)\n  sha224    (equivalent to sha224sum)\n  sha256    (equivalent to sha256sum)\n  sha384    (equivalent to sha384sum)\n  sha512    (equivalent to sha512sum)\n  blake2b   (equivalent to b2sum)\n  sm3       (only available through cksum)\n\nWhen checking, the input should be a former output of this program,\nor equivalent standalone program.\n';
 else s+='\nThe sums are computed as described in '+ref+'.\nWhen checking, the input should be a former output of this program.\nThe default mode is to print a line with: checksum, a space,\na character indicating input mode (\'*\' for binary, \' \' for text\nor where binary is insignificant), and name for each FILE.\n\nThere is no difference between binary mode and text mode on GNU systems.\n';
 return s+anc.slice(cut).replace(/info '\(coreutils\) sha(?:224|256|384|512)sum invocation'/,"info '(coreutils) sha2 utilities'");
}
function filename(s:string,escaped:boolean):string|undefined{return escaped?unescape(s):s.includes('\0')?undefined:s;}
interface Checked {algo:Algorithm;length:number;digest:string;file:string}
function split_3(input:string,o:Options,reverse:{mode:number}):Checked|undefined{
 let s=input.replace(/^[ \t]+/,'');const escaped=s.startsWith('\\');if(escaped)s=s.slice(1);let algo=o.algo,length=o.length;
 if(o.program==='cksum'&&!o.specified){const tag=/^[^\t (\-]+/.exec(s)?.[0];const a=algos.find(k=>tags[k]===tag);if(!a||legacy(a))return;algo=a;length=bits[a];o.algo=a;}
 if(s.startsWith(tags[algo])){
  s=s.slice(tags[algo].length);
  if(o.program==='cksum'||o.program==='b2sum'){
   length=bits[algo];if(s.startsWith('-')){const m=/^-([0-9]+)/.exec(s);if(!m)return;length=Number(m[1]);if(length<8||length>bits[algo]||length%8)return;s=s.slice(m[0].length);}
  }
  if(s.startsWith(' '))s=s.slice(1);if(!s.startsWith('('))return;s=s.slice(1);
  const close=s.lastIndexOf(')');if(close<0)return;const file=filename(s.slice(0,close),escaped),m=/^[ \t]*=[ \t]*(\S+)$/.exec(s.slice(close+1));if(file===undefined||!m||!valid_digits(m[1],length,o.program==='cksum'))return;
  return {algo,length,digest:m[1],file};
 }
 if(o.program==='cksum'&&!o.specified)return;
 const m=/^([^ \t]+)[ \t](.*)$/s.exec(s);if(!m)return;
 const digest=m[1];if(algo==='blake2b'){length=digest.length*4;if(length<8||length>512||length%8)return;}
 if(!valid_digits(digest,length,o.program==='cksum'))return;
 let file=m[2];if(file.length===1||!file.startsWith(' ')&&!file.startsWith('*')){if(reverse.mode===0)return;reverse.mode=1;}else if(reverse.mode!==1){reverse.mode=0;file=file.slice(1);}
 const decoded=filename(file,escaped);if(decoded===undefined)return;return {algo,length,digest,file:decoded};
}
function valid_digits(s:string,length:number,allowB64:boolean):boolean{
 if(s.length===length/4&&/^[a-fA-F0-9]+$/.test(s))return true;
 if(!allowB64)return false;const n=length/8,b64Length=4*Math.ceil(n/3),pad=(3-n%3)%3;
 return s.length===b64Length&&new RegExp('^[A-Za-z0-9+/]{'+(b64Length-pad)+'}={'+pad+'}$').test(s);
}
async function digest_file(file:string,a:Algorithm,length:number,io:DigestIO):Promise<Digest>{
 const f=file==='-'?io.stdin:await io.open(file),h=createDigest(a,length);
 try{for(;;){const b=await f.read(32768);if(!b.length)break;h.update(b);}return h.finish();}finally{if(file!=='-')await f.close();}
}
async function output_file(file:string,d:Digest,o:Options,args:boolean,io:DigestIO):Promise<void>{
 if(o.raw){await io.write(d.bytes);return;}const delim=o.zero?'\0':'\n';
 if(legacy(o.algo)){let s='';if(o.algo==='bsd')s=String(d.sum).padStart(5,'0')+' '+String((d.length+1023n)/1024n).padStart(5);else if(o.algo==='sysv')s=String(d.sum)+' '+String((d.length+511n)/512n);else s=String(d.sum)+' '+d.length;await io.write(s+(args?' '+file:'')+delim);return;}
 const esc=!o.zero&&problem(file),name=esc?escape(file):file,tag=tags[o.algo]+(o.algo==='blake2b'&&o.length<512?'-'+o.length:'');
 const sum=o.base64?base64(d.bytes):hex(d.bytes);await io.write((esc?'\\':'')+(o.tag?tag+' ('+name+') = '+sum:sum+' '+(o.binary===1?'*':' ')+name)+delim);
}
async function* lines(file:DigestFile):AsyncGenerator<string>{
 const decoder=new TextDecoder('utf-8',{ignoreBOM:true});let pending='';for(;;){const b=await file.read(32768);if(!b.length)break;pending+=decoder.decode(b,{stream:true});let end:number;while((end=pending.indexOf('\n'))>=0){yield pending.slice(0,end);pending=pending.slice(end+1);}}pending+=decoder.decode();if(pending)yield pending;
}
async function digest_check(file:string,o:Options,io:DigestIO,diag:(s:string)=>void,reverse:{mode:number}):Promise<boolean>{
 const name=file==='-'?'standard input':file;let f:DigestFile;try{f=file==='-'?io.stdin:await io.open(file);}catch(e){diag(quote(name)+': '+errorReason(e));return false;}
 let lineNumber=0,malformed=0,failed=0,mismatch=0,proper=false,matched=false;
 try{for await(let line of lines(f)){lineNumber++;if(line.startsWith('#'))continue;line=line.replace(/\r$/,'');if(!line)continue;const check=split_3(line,o,reverse);if(!check||file==='-'&&check.file==='-'){malformed++;if(o.warn)diag(quote(name)+': '+lineNumber+': improperly formatted '+tags[o.algo]+' checksum line');continue;}proper=true;
  const fn=(problem(check.file)?'\\'+escape(check.file):check.file);let d:Digest;
  try{d=await digest_file(check.file,check.algo,check.length,io);}catch(e){if(o.ignoreMissing&&errorCode(e)==='ENOENT')continue;diag(quote(check.file)+': '+errorReason(e));failed++;if(!o.statusOnly)await io.write(fn+': FAILED open or read\n');continue;}
  const same=check.digest.length===check.length/4?check.digest.toLowerCase()===hex(d.bytes):check.digest===base64(d.bytes);
  if(same)matched=true;else mismatch++;if(!o.statusOnly&&(!same||!o.quiet))await io.write(fn+': '+(same?'OK':'FAILED')+'\n');
 }}catch(e){diag(quote(name)+': read error');return false;}finally{if(file!=='-')await f.close();}
 if(!proper)diag(quote(name)+': no properly formatted checksum lines found');else if(!o.statusOnly){if(malformed)diag('WARNING: '+malformed+' '+(malformed===1?'line is':'lines are')+' improperly formatted');if(failed)diag('WARNING: '+failed+' listed file'+(failed===1?'':'s')+' could not be read');if(mismatch)diag('WARNING: '+mismatch+' computed checksum'+(mismatch===1?'':'s')+' did NOT match');if(o.ignoreMissing&&!matched)diag(quote(name)+': no file was verified');}
 return proper&&matched&&!failed&&!mismatch&&(!o.strict||!malformed);
}
const baseLong:Record<string,string>={binary:'b',check:'c','ignore-missing':'ignore-missing',quiet:'quiet',status:'status',warn:'w',strict:'strict',tag:'tag',zero:'z',text:'t',help:'help',version:'version'};
export async function main(program:Program,argv:readonly string[],io:DigestIO,env:Record<string,string>={}):Promise<CommandResult>{
 const o:Options={program,algo:defaultAlgo(program),specified:false,length:0,check:false,binary:-1,tag:-1,zero:false,raw:false,base64:false,debug:false,ignoreMissing:false,statusOnly:false,warn:false,quiet:false,strict:false};
 const ck=program==='cksum',bl=program==='b2sum';let stderr='',status=0,lengthStr='';
 const result=(stdout=''):CommandResult=>({stdout,stderr,status});
 const diag=(s:string)=>{stderr+=program+': '+s+'\n';};
 const fail=(s:string,help=false)=>{diag(s);if(help)stderr+="Try '"+program+" --help' for more information.\n";status=1;return result();};
 const longopts={...baseLong,...(ck||bl?{length:'l'}:{}),...(ck?{algorithm:'a',base64:'base64',debug:'debug',raw:'raw',untagged:'untagged'}:{})};
 const paths:string[]=[];
 for(let i=0;i<argv.length;i++){
  const arg=argv[i];if(arg==='--'){paths.push(...argv.slice(i+1));break;}if(arg==='-'||!arg.startsWith('-')){paths.push(arg);if(env.POSIXLY_CORRECT!==undefined){paths.push(...argv.slice(i+1));break;}continue;}
  let opts:string[],value:string|undefined,longName:string|undefined;
  if(arg.startsWith('--')){const eq=arg.indexOf('='),name=arg.slice(2,eq<0?undefined:eq),matches=Object.keys(longopts).filter(k=>k.startsWith(name));longName=matches.includes(name)?name:matches.length===1?matches[0]:undefined;if(!longName)return fail(matches.length?"option '"+arg+"' is ambiguous; possibilities: "+matches.map(k=>"'--"+k+"'").join(' '):"unrecognized option '"+arg+"'",true);opts=[longopts[longName as keyof typeof longopts]!];if(['a','l'].includes(opts[0])){value=eq>=0?arg.slice(eq+1):argv[++i];if(value===undefined)return fail("option '--"+longName+"' requires an argument",true);}else if(eq>=0)return fail("option '--"+longName+"' doesn't allow an argument",true);}
  else opts=[...arg.slice(1)];
  for(let j=0;j<opts.length;j++){const c=opts[j];if(!longName&&(ck&&c==='a'||(ck||bl)&&c==='l')){value=opts.slice(j+1).join('')||argv[++i];opts.length=j+1;if(value===undefined)return fail("option requires an argument -- '"+c+"'",true);}
   switch(c){
    case 'help':return result(usage(program));case 'version':return result(version(program,ck?'Padraig Brady and Q. Frank Xia':bl?'Padraig Brady and Samuel Neves':'Ulrich Drepper, Scott Miller, and David Madore'));
    case 'a':if(!ck) return fail("invalid option -- 'a'",true);if(!algos.includes(value as Algorithm)){diag("invalid argument "+q(value!)+" for '--algorithm'");stderr+="Valid arguments are:\n"+algos.map(a=>"  - '"+a+"'\n").join('')+"Try '"+program+" --help' for more information.\n";status=1;return result();}o.algo=value as Algorithm;o.specified=true;break;
    case 'l':if(!ck&&!bl)return fail("invalid option -- 'l'",true);lengthStr=value!;if(!/^\s*\+?\d+$/.test(value!))return fail('invalid length: '+q(value!));o.length=Number(BigInt(value!)>512n?512n:BigInt(value!));break;
    case 'c':o.check=true;break;case 'b':o.binary=1;break;case 't':o.binary=0;break;
    case 'status':o.statusOnly=true;o.warn=o.quiet=false;break;case 'w':o.statusOnly=o.quiet=false;o.warn=true;break;case 'quiet':o.statusOnly=o.warn=false;o.quiet=true;break;
    case 'strict':o.strict=true;break;case 'ignore-missing':o.ignoreMissing=true;break;case 'tag':o.tag=1;o.binary=1;break;case 'untagged':if(o.tag===1)o.binary=-1;o.tag=0;break;case 'z':o.zero=true;break;case 'raw':o.raw=true;break;case 'base64':o.base64=true;break;case 'debug':o.debug=true;break;
    default:return fail("invalid option -- '"+c+"'",true);
   }
  }
 }
 if(o.length&&ck&&o.algo!=='blake2b')return fail('--length is only supported with --algorithm=blake2b');
 if(o.length%8){diag('invalid length: '+q(lengthStr));return fail('length is not a multiple of 8');}if(!o.length)o.length=bits[o.algo];
 if(ck&&o.check&&o.specified&&legacy(o.algo))return fail('--check is not supported with --algorithm={bsd,sysv,crc,crc32b}');
 if(o.base64&&o.raw)return fail('--base64 and --raw are mutually exclusive',true);
 if(o.tag===-1)o.tag=ck?1:0;
 if(o.tag&&o.binary===0)return fail(ck?'--text mode is only supported with --untagged':'--tag does not support --text mode',true);
 if(o.zero&&o.check)return fail('the --zero option is not supported when verifying checksums',true);
 if(!ck&&o.tag&&o.check)return fail('the --tag option is meaningless when verifying checksums',true);
 if(o.binary>=0&&o.check)return fail('the --binary and --text options are meaningless when verifying checksums',true);
 for(const [value,opt] of [[o.ignoreMissing,'ignore-missing'],[o.statusOnly,'status'],[o.warn,'warn'],[o.quiet,'quiet'],[o.strict,'strict']] as const)if(value&&!o.check)return fail('the --'+opt+' option is meaningful only when verifying checksums',true);
 if(o.binary<0)o.binary=0;if(paths.length>1&&o.raw)return fail('the --raw option is not supported with multiple files');
 const reverse={mode:-1};
 // Scalar implementation is deliberate: do not report native SIMD support.
 if(o.debug&&o.algo==='crc')diag('using scalar checksum implementation');
 for(const file of paths.length?paths:['-']){
  if(o.check){if(!await digest_check(file,o,io,diag,reverse))status=1;}
  else{try{const d=await digest_file(file,o.algo,o.length,io);await output_file(file,d,o,!!paths.length,io);}catch(e){diag(quote(file)+': '+errorReason(e));status=1;}}
 }
 return result();
}
