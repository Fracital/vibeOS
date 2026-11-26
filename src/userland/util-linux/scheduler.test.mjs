import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){try{return n(s,c);}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e;}}});
const {main:taskset}=await import('./taskset.ts'),{main:ionice}=await import('./ionice.ts'),{main:setsid}=await import('./setsid.ts'),{cpulist_parse,cpulist_create,cpumask_parse,cpumask_create}=await import('./cpuset.ts');
const env={LC_ALL:'C',PATH:'/usr/bin:/bin'};
const native=(n,a)=>{const r=spawnSync('/usr/bin/'+n,a,{env,encoding:'utf8',argv0:n});return {stdout:r.stdout,stderr:r.stderr,status:r.status};};
const unavailable=async()=>{throw Error('ENOSYS');};
test('taskset native option and malformed list/mask diagnostics',async()=>{
 const io={pid:()=>1,maxCPUs:async()=>192,getaffinity:unavailable,setaffinity:unavailable,tids:unavailable,noSetAffinity:async()=>false,exec:unavailable};
 for(const args of [[],['--help'],['--version'],['--bad'],['-p','x'],['-p'],['-pc','1-0','123'],['-pc','1-2:0','123'],['-p','wrong','123'],['3']])assert.deepEqual(await taskset(args,io),native('taskset',args),args.join(' '));
 assert.equal(cpulist_create(cpulist_parse('0,1,3-9:2,20-22',192)),'0,1,3,5,7,9,20-22');
 assert.equal(cpumask_create(cpumask_parse('0x1,23',192)),'123');
});
test('taskset private child affinity query and set with real readback',async()=>{
 const child=spawn('/usr/bin/sleep',['30'],{stdio:'ignore'});
 try{
  const pid=child.pid,query=()=>native('taskset',['-pc',String(pid)]);
  const current=query();assert.equal(current.status,0);const allowed=cpulist_parse(current.stdout.split(': ')[1].trim(),4096);
  const io={pid:()=>pid,maxCPUs:async()=>4096,getaffinity:async p=>{assert.equal(p,pid);return cpulist_parse(query().stdout.split(': ')[1].trim(),4096);},setaffinity:async(p,cpus)=>{assert.equal(p,pid);assert.equal(native('taskset',['-pc',cpulist_create(cpus),String(p)]).status,0);},tids:async()=>[pid],noSetAffinity:async()=>false,exec:unavailable};
  assert.deepEqual(await taskset(['-pc',String(pid)],io),current);
  const first=Math.min(...allowed);
  assert.deepEqual(await taskset(['-pc',String(first),String(pid)],io),{stdout:current.stdout+"pid "+pid+"'s new affinity list: "+first+'\n',stderr:'',status:0});
  assert.equal(query().stdout,"pid "+pid+"'s current affinity list: "+first+'\n');
 }finally{child.kill();}
});
test('ionice native diagnostics and private child query',async()=>{
 const io={get:async()=>{throw Error('ESRCH');},set:async()=>{throw Error('ESRCH');},exec:unavailable};
 for(const args of [['--help'],['--version'],['--bad'],['-c','wrong'],['-p','x'],['-p','123','-P','456'],['-n','bad'],['-c','9'],['-c','idle','-n','4'],['-p','2147483647']])assert.deepEqual(await ionice(args,io),native('ionice',args),args.join(' '));
 const child=spawn('/usr/bin/sleep',['30'],{stdio:'ignore'});
 try{
  const pid=child.pid,query=()=>native('ionice',['-p',String(pid)]);
  const read=async(w,p)=>{assert.equal(w,1);assert.equal(p,pid);const r=query();assert.equal(r.status,0);const [name,data]=r.stdout.trim().split(': prio ');return ['none','realtime','best-effort','idle'].indexOf(name)*8192+Number(data??7);};
  const actual={get:read,set:async(w,p,value)=>{assert.equal(w,1);assert.equal(p,pid);assert.equal(native('ionice',['-c',String(value>>13),'-n',String(value&8191),'-p',String(p)]).status,0);},exec:unavailable};
  assert.deepEqual(await ionice(['-p',String(pid)],actual),query());
  assert.equal((await ionice(['-c','idle','-p',String(pid)],actual)).status,0);
  assert.deepEqual(await ionice(['-p',String(pid)],actual),query());
 }finally{child.kill();}
});
test('setsid native CLI and provider fork/ctty/exec order',async()=>{
 const calls=[],io={pid:()=>1,pgrp:()=>1,fork:async(child,wait)=>{calls.push(['fork',wait]);return child();},setsid:async()=>{calls.push('setsid');},ctty:async()=>{calls.push('ctty');},exec:async argv=>{calls.push(argv);return {stdout:'',stderr:'',status:7};}};
 for(const args of [[],['--help'],['--version'],['--bad'],['-c']])assert.deepEqual(await setsid(args,io),native('setsid',args));
 assert.equal((await setsid(['-cw','sh','-c','exit 7'],io)).status,7);
 assert.deepEqual(calls,[['fork',true],'setsid','ctty',['sh','-c','exit 7']]);
 assert.equal(native('setsid',['-fw','sh','-c','exit 7']).status,7);
});
const {main:flock}=await import('./flock.ts'),{main:prlimit}=await import('./prlimit.ts');
test('flock CLI plus real inherited open-description locks',async t=>{
 const {mkdtemp,open,rm}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const root=await mkdtemp(tmpdir()+'/vibe-flock-');t.after(()=>rm(root,{recursive:true,force:true}));
 const path=root+'/lock',handles=new Map();
 const io={open:async(p,f,create)=>{assert.equal(p,path);const flags=f==='read'?(create?64:0):f==='write'?65:66;const h=await open(p,flags,0o666);handles.set(h.fd,h);return h.fd;},close:async fd=>{await handles.get(fd).close();handles.delete(fd);},accessRW:async()=>true,now:()=>performance.now(),
 lock:async(fd,api,type,nb,deadline)=>{const args=[...(api==='ofd'?['--fcntl']:[]),type==='exclusive'?'-x':type==='shared'?'-s':'-u',...(nb?['-n']:deadline===null?[]:['-w',String(Math.max(0,deadline-performance.now())/1000)]),'3'];const r=spawnSync('/usr/bin/flock',args,{stdio:['ignore','pipe','pipe',fd],env});if(r.status===1)throw Error('EAGAIN');if(r.status!==0)throw Error('EBADF');},
 run:async(argv,fd,close,noFork)=>{const r=spawnSync(argv[0],argv.slice(1),{env,encoding:'utf8',stdio:['ignore','pipe','pipe',close?'ignore':fd]});return {stdout:r.stdout,stderr:r.stderr,status:r.status};}};
 for(const args of [[],['--help'],['--version'],['--bad'],['-E','999'],['-w','x'],['-F','-o'],['--'],['bad'],[path,'-c'],[path,'/bin/echo','ok']])assert.deepEqual(await flock(args,io,env),native('flock',args),args.join(' '));
 const holder=await open(path,'r+');try{assert.equal(spawnSync('/usr/bin/flock',['-x','3'],{stdio:['ignore','ignore','ignore',holder.fd]}).status,0);
  assert.deepEqual(await flock(['-n','-E','42',path,'/bin/true'],io,env),native('flock',['-n','-E','42',path,'/bin/true']));
 }finally{await holder.close();}
});
test('prlimit CLI, real private-child read and soft limit modification',async()=>{
 const child=spawn('/usr/bin/sleep',['30'],{stdio:'ignore'});
 try{
  const pid=child.pid,read=async(p,resource)=>{assert.equal(p,pid);const r=native('prlimit',['-p',String(pid),'--'+resource.toLowerCase(),'-o','SOFT,HARD','--noheadings','--raw']);assert.equal(r.status,0);const [soft,hard]=r.stdout.trim().split(/ +/).map(s=>s==='unlimited'?(1n<<64n)-1n:BigInt(s));return {soft,hard};};
  const io={pid:()=>pid,get:async(p,n)=>{if(p!==pid)throw Error('ESRCH');return read(p,n);},set:async(p,n,l)=>{assert.equal(p,pid);assert.equal(native('prlimit',['-p',String(pid),'--'+n.toLowerCase()+'='+l.soft+':'+l.hard]).status,0);},exec:unavailable};
  for(const args of [['--help'],['--version'],['--bad'],['--pid','x'],['-p','1','-p','2'],['-p','1','true'],['--nofile='],['--nofile=4:3'],['--output','XYZ'],['-p','2147483647','--nofile']])assert.deepEqual(await prlimit(args,io),native('prlimit',args),args.join(' '));
  for(const opts of [[],['--raw'],['--noheadings'],['-o','RESOURCE,SOFT,HARD'],['--raw','--noheadings','-o','SOFT,HARD']]){
   const args=['-p',String(pid),'--nofile','--nice',...opts];assert.deepEqual(await prlimit(args,io),native('prlimit',args),args.join(' '));
  }
  const old=await read(pid,'NOFILE'),value=old.soft>64n?64n:old.soft;assert.equal((await prlimit(['-p',String(pid),'--nofile='+value+':'],io)).status,0);assert.equal((await read(pid,'NOFILE')).soft,value);
 }finally{child.kill();}
});
