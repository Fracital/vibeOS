// util-linux 2.41.5 misc-utils/uuidgen.c; libuuid/src/{gen_uuid,parse,predefined,unparse}.c.
// Copyright (C) 1999 Andreas Dilger and Theodore Ts'o. GPL.
import {createDigest} from '../coreutils/digest-stream';
import {getopt,bad,ok,UsageError} from './getopt';
import type {CommandResult} from '../coreutils/common';
const options=[{short:'r',long:'random'},{short:'t',long:'time'},{short:'n',long:'namespace',arg:'required' as const},{short:'N',long:'name',arg:'required' as const},{short:'m',long:'md5'},{short:'C',long:'count',arg:'required' as const},{short:'s',long:'sha1'},{short:'6',long:'time-v6'},{short:'7',long:'time-v7'},{short:'x',long:'hex'}];
const groups=['67mrst','Cms','Nrt','nrt'];
const help=`
Usage:
 uuidgen [options]

Create a new UUID value.

Options:
 -r, --random          generate random-based uuid
 -t, --time            generate time-based uuid
 -n, --namespace <ns>  generate hash-based uuid in this namespace
                        available namespaces: @dns @url @oid @x500
 -N, --name <name>     generate hash-based uuid from this name
 -m, --md5             generate md5 hash
 -C, --count <num>     generate more uuids in loop
 -s, --sha1            generate sha1 hash
 -6, --time-v6         generate time-based v6 uuid
 -7, --time-v7         generate time-based v7 uuid
 -x, --hex             interpret name as hex string

 -h, --help          display this help
 -V, --version       display version

For more details see uuidgen(1).
`;
const aliases:Record<string,string>={dns:'6ba7b810-9dad-11d1-80b4-00c04fd430c8',url:'6ba7b811-9dad-11d1-80b4-00c04fd430c8',oid:'6ba7b812-9dad-11d1-80b4-00c04fd430c8',x500:'6ba7b814-9dad-11d1-80b4-00c04fd430c8'};
const hex=(s:string)=>Uint8Array.from(s.match(/../g)??[],v=>parseInt(v,16));
const format=(b:Uint8Array)=>Array.from(b,(v,i)=>([4,6,8,10].includes(i)?'-':'')+v.toString(16).padStart(2,'0')).join('');
function setVersion(b:Uint8Array,version:number){b[6]=(b[6]&15)|(version<<4);b[8]=(b[8]&63)|128;return b;}
export interface UUIDIO {
 random(bytes:Uint8Array):void;
 now():number;
 // Clock sequence, node and timestamp must be supplied by a real persistent
 // libuuid-compatible clock provider for time-v1 and time-v6.
 time?(version:1|6):Promise<Uint8Array>;
 write(s:string):Promise<void>;
 signal?:AbortSignal;
}
export async function main(argv:readonly string[],io:UUIDIO,env:Record<string,string>={}):Promise<CommandResult>{
 const err=(msg:string,help=false)=>bad('uuidgen',msg,help);
 const seen=new Set<string>();let type='r',namespace:string|undefined,name:string|undefined,count=1,isHex=false;
 try{
  for(const {option,value} of getopt(argv,options,env.POSIXLY_CORRECT===undefined)){
   for(const group of groups)if(group.includes(option)&&[...group].some(o=>o!==option&&seen.has(o)))return err('mutually exclusive arguments: '+[...group].map(o=>'--'+options.find(x=>x.short===o)!.long).join(' '));
   seen.add(option);
   switch(option){
    case 'h':return ok(help);case 'V':return ok('uuidgen from util-linux 2.41.5\n');
    case 'n':namespace=value;break;case 'N':name=value;break;case 'x':isHex=true;break;
    case 'C':{
     if(!/^[ \t\n\r\v\f]*[+-]?\d+$/.test(value))return err("invalid count argument: '"+value+"'");
     const n=BigInt(value.trim());if(n<0n||n>4294967295n)return err("invalid count argument: '"+value+"': Numerical result out of range");
     count=Number(n);break;
    }
    default:type=option;
   }
  }
 }catch(e){if(e instanceof UsageError)return err(e.message,e.help);throw e;}
 const hashed=type==='m'||type==='s';
 if(namespace!==undefined){
  if(name===undefined)return err('--namespace requires --name argument',true);
  if(!hashed)return err('--namespace requires --md5 or --sha1',true);
 }else{
  if(name!==undefined)return err('--name requires --namespace argument',true);
  if(hashed)return err('--md5 or --sha1 requires --namespace argument',true);
 }
 let data=new TextEncoder().encode(name??'');
 if(name!==undefined&&isHex){if(!/^(?:[0-9a-fA-F]{2})*$/.test(name))return err('not a valid hex string',true);data=hex(name);}
 for(let i=0;i<count;i++){
  if(io.signal?.aborted)throw Error('Process exited');
  let b=new Uint8Array(16);
  if(hashed){
   const ns=namespace!;let resolved=ns;
   if(ns.startsWith('@')&&ns.length>1){if(!Object.hasOwn(aliases,ns.slice(1)))return err("unknown namespace alias: '"+ns+"'",true);resolved=aliases[ns.slice(1)];}
   if(!/^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$/.test(resolved))return err("invalid uuid for namespace: '"+ns+"'",true);
   const digest=createDigest(type==='m'?'md5':'sha1');digest.update(hex(resolved.replace(/-/g,'')));digest.update(data);
   b.set(digest.finish().bytes.subarray(0,16));setVersion(b,type==='m'?3:5);
  }else if(type==='t'||type==='6'){
   if(!io.time)return err('time-based UUID clock provider unavailable');
   const time=await io.time(type==='t'?1:6);if(time.length!==16)throw Error('Invalid UUID clock response');b.set(time);setVersion(b,type==='t'?1:6);
  }else{
   io.random(b);
   if(type==='7'){
    let now=BigInt(Math.trunc(io.now()));for(let j=5;j>=0;j--){b[j]=Number(now&255n);now>>=8n;}setVersion(b,7);
   }else setVersion(b,4);
  }
  await io.write(format(b)+'\n');
 }
 return ok();
}
