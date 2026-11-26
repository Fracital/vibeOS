import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,rm,writeFile,open} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){if(s.startsWith('.')&&!/\.[a-z]+$/.test(s))return n(s+'.ts',c);return n(s,c);}});
const {registerCommands:core}=await import('./coreutils/stream.command.ts');
const {registerCommands:hex}=await import('./util-linux/hexdump.command.ts');

test('stream commands register and preserve caller-scoped descriptor and byte I/O',async t=>{
 const commands=new Map();
 for(const register of [core,hex])register((name,module,meta)=>{assert.ok(!commands.has(name));assert.ok(meta.upstream);commands.set(name,module);});
 assert.deepEqual([...commands.keys()].sort(),['b2sum','cksum','factor','hexdump','numfmt','sha224sum','sha384sum','sha512sum','tsort']);
 const root=await mkdtemp(join(tmpdir(),'vibe-stream-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const file=Buffer.from([0,1,2,255,10,13,42]);await writeFile(join(root,'file'),file);await writeFile(join(root,'pairs'),'a b\nb c\n');
 const cases=[
  ['factor',['--exponents','1000','97'],''],
  ['factor',[],'1000 97\n'],
  ['numfmt',['--to=si'],'1000\n2000000\n'],
  ['tsort',['pairs'],''],
  ['tsort',[],'b c\na b\n'],
  ['sha224sum',['file','-'],file],
  ['sha384sum',['file'],''],
  ['sha512sum',['file'],''],
  ['b2sum',['-l','128','file'],''],
  ['cksum',['-a','sha256','--raw','file'],''],
  ['cksum',['-a','crc','file'],''],
  ['hexdump',['-C','file'],''],
  ['hexdump',['-C','-s','2','file'],''],
  ['hexdump',['-C'],file],
  ['sha224sum',['missing'],''],
 ];
 for(const [name,args,raw] of cases)await t.test(name+' '+args.join(' '),async()=>{
  const input=Buffer.from(raw),caller={pid:71},cwd='/home/user';let pos=0,next=1;
  const handles=new Map(),out=[],err=[];
  const fs={
   async openHandle(path,flags,c){assert.deepEqual(c,caller);assert.equal(flags,0);assert.ok(path.startsWith(cwd+'/'));const file=await open(join(root,path.slice(cwd.length+1)),'r');const handle=next++;handles.set(handle,file);return {handle};},
   async fstatHandle(handle,c){assert.deepEqual(c,caller);const s=await handles.get(handle).stat();return {size:s.size,isFile:s.isFile(),isDirectory:s.isDirectory()};},
   async readHandle(handle,n,position,c){assert.deepEqual(c,caller);const b=Buffer.alloc(Math.min(n,3)+1,0xee),{bytesRead}=await handles.get(handle).read(b,0,b.length-1,position);return {bytes:b,bytesRead};},
   async closeHandle(handle,c){assert.deepEqual(c,caller);const file=handles.get(handle);assert.ok(file);handles.delete(handle);await file.close();},
  };
  const env={LC_ALL:'C'};
  const ctx={pid:caller.pid,caller,cwd,env,argv:args,fs,signal:new AbortController().signal,read:async n=>{const b=input.subarray(pos,pos+Math.min(n,3));pos+=b.length;return b;},write:async b=>out.push(Buffer.from(b)),error:async b=>err.push(Buffer.from(b))};
  const status=await commands.get(name).run(ctx);
  assert.equal(handles.size,0);
  const native=spawnSync('/usr/bin/'+name,args,{env,cwd:root,argv0:name,input});
  assert.equal(status,native.status);assert.deepEqual(Buffer.concat(out),native.stdout);assert.deepEqual(Buffer.concat(err),native.stderr);
 });
});
