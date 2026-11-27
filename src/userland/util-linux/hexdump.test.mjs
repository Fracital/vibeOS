import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,open} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {main} from './hexdump.ts';
test('hexdump native byte oracle',async t=>{
 const root=await mkdtemp(join(tmpdir(),'vibe-hex-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const a=join(root,'a'),b=join(root,'b'),fmt=join(root,'fmt'),missing=join(root,'missing');
 const input=Buffer.from([0,1,2,9,10,13,127,255,65,66,67,68,69,70,71,72,0,1,2,9,10,13,127,255,65,66,67,68,69,70,71,72,0,65,255]);
 await writeFile(a,input.subarray(0,5));await writeFile(b,input.subarray(5));await writeFile(fmt,'# comment\n"%_Ax\\n"\n"%_ax: " 4/1 "%02x " "\\n"\n');
 const cases=[[],['-b'],['-X'],['-c'],['-C'],['-d'],['-o'],['-x'],['-v','-C'],['-C','-b'],['-b','-C'],['-C','-C'],['-n','0'],['-n','7','-C'],['-n','16'],['-n','17'],['-n','32'],['-s','1'],['-s','1',a,b],['-s','10',a,b],['-s','99',a,b],[a,b],['-C',missing,a],['-C',missing],['-C',root],['-e','1/1 "%02x "'],['-e','4/1 "%02x " "\\n"'],['-e','"%_ax: " 2/1 "%02x " "\\n"'],['-e','1/1 "%_p"'],['-e','1/1 "%c"'],['-e','1/1 "%_u"'],['-e','1/2 "%x %x"'],['-e','"%s"'],['-e','"%%"'],['-e','"%_Aq"'],['-e','"%02x"'],['-e','4/1 "%02x  "'],['-e','4/1 "%02x\\n"'],['-e','1/4 "%08x"'],['-e','1/1 "%#04x"'],['-e','1/1 "%03d"'],['-e','"%_Ax\\n"'],['-f',fmt],['-f',missing],['-e','1/1 "%02x_L[red]"','--color=never'],['--help'],['--version'],['--bad'],['-s','-1'],['-n','abc'],['-L=bad'],['-Lnever']];
 for(const argv of cases)await t.test(JSON.stringify(argv),async()=>{
  const env={LC_ALL:'C',PATH:'/usr/bin:/bin'};const native=spawnSync('/usr/bin/hexdump',argv,{env,input,argv0:'hexdump'});let pos=0;const out=[];
  const io={stdin:{read:async n=>{const v=input.subarray(pos,pos+n);pos+=v.length;return v;},seek:async()=>{throw Object.assign(Error('Illegal seek'),{code:'ESPIPE'});},close:async()=>{}},open:async p=>{const f=await open(p,'r');const s=await f.stat({bigint:true});let off=0;return {size:s.size,regular:s.isFile(),read:async n=>{const buf=Buffer.alloc(n);const {bytesRead}=await f.read(buf,0,n,off);off+=bytesRead;return buf.subarray(0,bytesRead);},seek:async p=>{off=Number(p);},close:()=>f.close()};},write:async v=>{out.push(Buffer.from(v));}};
  const actual=await main(argv,io,env);assert.deepEqual({stdout:Buffer.concat([...out,Buffer.from(actual.stdout)]).toString('latin1'),stderr:actual.stderr,status:actual.status},{stdout:native.stdout.toString('latin1'),stderr:native.stderr.toString(),status:native.status});
 });
});
