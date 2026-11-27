import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,open} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {main} from './more.ts';
test('more noninteractive native byte oracle',async t=>{
 const root=await mkdtemp(join(tmpdir(),'vibe-more-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const a=join(root,'a'),b=join(root,'b'),binary=join(root,'elf'),missing=join(root,'missing');
 await writeFile(a,'a\n\nb\n\nc\n');await writeFile(b,Buffer.from([0x61,0,0xff,10]));await writeFile(binary,Buffer.from([0x7f,0x45,0x4c,0x46,0]));
 const input=Buffer.from('stdin\n');
 const cases=[[],[a],[a,b],[binary],[root],[missing],[missing,a],['-s',a],['+3',a],['+/b',a],['-n','2',a],['-3',a],['--help'],['--version'],['--bad'],['-n'],['-n','-1'],['--lines=65536'],['--lines=foo'],['-99999'],['+9999999999'],['--','-3',a]];
 for(const argv of cases)await t.test(JSON.stringify(argv),async()=>{
  const env={LC_ALL:'C',PATH:'/usr/bin:/bin'};const native=spawnSync('/usr/bin/more',argv,{env,input,argv0:'more'});let pos=0;const out=[];
  const io={stdinTty:false,stdoutTty:false,stdin:{size:BigInt(input.length),directory:false,read:async n=>{const v=input.subarray(pos,pos+n);pos+=v.length;return v;},seek:async p=>{pos=Number(p);},close:async()=>{}},open:async p=>{const f=await open(p,'r');const s=await f.stat({bigint:true});let off=0;return {size:s.size,directory:s.isDirectory(),read:async n=>{const buf=Buffer.alloc(n);const {bytesRead}=await f.read(buf,0,n,off);off+=bytesRead;return buf.subarray(0,bytesRead);},seek:async p=>{off=Number(p);},close:()=>f.close()};},write:async v=>{out.push(Buffer.from(v));}};
  const actual=await main(argv,io,env);assert.deepEqual({stdout:Buffer.concat([...out,Buffer.from(actual.stdout)]),stderr:actual.stderr,status:actual.status},{stdout:native.stdout,stderr:native.stderr.toString(),status:native.status});
 });
});
