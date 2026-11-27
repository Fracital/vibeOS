import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,open} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){return /^\.\/(common|digest-stream)$/.test(s)?n(s+'.ts',c):n(s,c);}});
const {main}=await import('./digest.ts');
test('digest CLI and check native bytes',async t=>{
 const root=await mkdtemp(join(tmpdir(),'vibe-digest-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const a='file a',b='file\\b\nc\rd',missing='missing';const input=Buffer.from([0,255,10,13,65,32,8]);await writeFile(join(root,a),input);await writeFile(join(root,b),'another\n');
 const env={LC_ALL:'C',PATH:'/usr/bin:/bin'};
 const cases=[];
 for(const p of ['sha224sum','sha384sum','sha512sum','b2sum','cksum']){
  for(const args of [[],['--help'],['--version'],[a,b],['-b',a],['--tag',b],['-z',b],['-t',a],['--quiet'],['--strict'],['--status'],['--warn'],['--ignore-missing'],['--bad'],[missing,a],['-z','-c'],['--tag','-t'],['-b','-c']])cases.push([p,args,input]);
  const normal=spawnSync('/usr/bin/'+p,[a,b],{env,cwd:root}).stdout;
  const tagged=spawnSync('/usr/bin/'+p,['--tag',a,b],{env,cwd:root}).stdout;
  if(p!=='cksum'){
   for(const args of [['-c'],['-c','--quiet'],['-c','--status'],['-c','--warn'],['-c','--strict']])cases.push([p,args,Buffer.concat([normal,Buffer.from('bad\n')])]);
   cases.push([p,['-c'],tagged],[p,['-c'],Buffer.from('nothing\n')],[p,['-c','--warn'],Buffer.from('bad\n')]);
  }
 }
 for(const algo of ['bsd','sysv','crc','crc32b','md5','sha1','sha224','sha256','sha384','sha512','blake2b','sm3']){
  for(const args of [[],['--raw'],['--base64'],['--untagged'],['--untagged','-b']])cases.push(['cksum',['-a',algo,...args],input]);
  if(!['bsd','sysv','crc','crc32b'].includes(algo)){
   for(const style of [['--tag'],['--untagged'],['--base64']]){
    const sums=spawnSync('/usr/bin/cksum',['-a',algo,...style,a,b],{env,cwd:root}).stdout;
    cases.push(['cksum',['-a',algo,'-c'],sums]);if(style[0]!=='--untagged')cases.push(['cksum',['-c'],sums]);
   }
  }
 }
 for(const args of [['-l','8'],['-l','128','--tag'],['-l','513'],['-l','7'],['-l','-1'],['-l','bad'],['-l','0']])cases.push(['b2sum',args,input]);
 for(const args of [['-a','bad'],['-l','8'],['--raw','--base64'],['--raw',a,b],['-a','crc','-c'],['-a','blake2b','-l','128','--tag']])cases.push(['cksum',args,input]);
 const good=spawnSync('/usr/bin/sha224sum',[a],{env,cwd:root}).stdout.toString();
 for(const [args,body] of [[['-c'],good.replace(/^./,'f')],[['-c'],good.replace(a,missing)],[['-c','--ignore-missing'],good.replace(a,missing)],[['-c','--status'],good.replace(a,missing)],[['-c'],good.replace(a,missing)+good],[['-c','--ignore-missing'],good.replace(a,missing)+good],[['-c'],good.toUpperCase().replace(a.toUpperCase(),a)],[['-c'],good.replace('  ',' ')],[['-c'],good.replace('  ',' ')+good],[['-c'],good+good.replace('  ',' ')],[['-c'],good.replace(a,'-')],[['-c'], '#comment\r\n\r\n'+good.replace(/\n/g,'\r\n')]])cases.push(['sha224sum',args,Buffer.from(body)]);
 for(let i=0;i<cases.length;i++){const [p,args,data]=cases[i];await t.test(i+' '+p+' '+JSON.stringify(args),async()=>{
  const native=spawnSync('/usr/bin/'+p,args,{env,input:data,cwd:root,argv0:p});let pos=0;const out=[];
  const io={stdin:{read:async n=>{const v=data.subarray(pos,pos+Math.min(n,19));pos+=v.length;return v;},close:async()=>{}},open:async p=>{const f=await open(join(root,p),'r');return {read:async n=>{const buf=Buffer.alloc(Math.min(n,17));const {bytesRead}=await f.read(buf);return buf.subarray(0,bytesRead);},close:()=>f.close()};},write:async v=>out.push(Buffer.from(v))};
  const actual=await main(p,args,io,env);assert.deepEqual({stdout:Buffer.concat([...out,Buffer.from(actual.stdout)]).toString('latin1'),stderr:actual.stderr,status:actual.status},{stdout:native.stdout.toString('latin1'),stderr:native.stderr.toString(),status:native.status});
 });}
});
