import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,rm,mkdir,lstat,writeFile,link,unlink,open,symlink,readlink} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){return /^\.\/(common|standard-options|tempname)$/.test(s)?n(s+'.ts',c):n(s,c);}});
const {main:mktemp}=await import('./mktemp.ts');
const {main:ln}=await import('./link.ts');
const {main:un}=await import('./unlink.ts');
const {main:sync}=await import('./sync.ts');
const {tryTempname}=await import('./tempname.ts');
const native=(p,args,cwd,env={})=>{const r=spawnSync('/usr/bin/'+p,args,{cwd,env:{LC_ALL:'C',...env},argv0:p});return {stdout:r.stdout.toString(),stderr:r.stderr.toString(),status:r.status};};
test('link and unlink native oracle with actual inode and symlink operations',async t=>{
 const root=await mkdtemp(join(tmpdir(),'vibe-fsops-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const a=join(root,'a'),b=join(root,'b');for(const d of [a,b]){await mkdir(d);await writeFile(join(d,'src'),'data');await symlink('src',join(d,'sym'));await mkdir(join(d,'dir'));}
 for(const [p,args] of [['link',['--help']],['link',['--version']],['link',[]],['link',['src']],['link',['src','x','y']],['link',['--bad']],['link',['-x']],['link',['src','dst']],['link',['src','dst']],['link',['sym','sym2']],['link',['dir','dir2']],['link',['absent','x']],['unlink',['--help']],['unlink',['--version']],['unlink',[]],['unlink',['a','b']],['unlink',['--bad']],['unlink',['dir']],['unlink',['dst']],['unlink',['dst']],['unlink',['sym2']]]){
  const expected=native(p,args,a),actual=p==='link'?await ln(args,{link:(s,d)=>link(join(b,s),join(b,d))}):await un(args,{unlink:s=>unlink(join(b,s))});assert.deepEqual(actual,expected,p+' '+args.join(' '));
  if(p==='link'&&args[1]==='dst'&&actual.status===0)assert.equal((await lstat(join(b,'src'))).ino,(await lstat(join(b,'dst'))).ino);
  if(p==='link'&&args[1]==='sym2'&&actual.status===0)assert.equal(await readlink(join(b,'sym2')),'src');
 }
});
test('mktemp native diagnostics, names, modes, and dry-run behavior',async t=>{
 const root=await mkdtemp(join(tmpdir(),'vibe-mktemp-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const env={TMPDIR:root};let printed='';
 const path=p=>p.startsWith('/')?p:join(root,p);
 const io={random64:()=>randomBytes(8).readBigUInt64LE(),createExclusive:(p,m)=>open(path(p),'wx+',m),mkdir:(p,m)=>mkdir(path(p),m),lstat:p=>lstat(path(p)),remove:(p,d)=>rm(path(p),{recursive:d}),writeName:async n=>{printed+=n;}};
 for(const args of [['--help'],['--version'],['-V'],['--bad'],['-p'],['--suffix'],['a'],['a','b'],['--suffix=/x','aXXX'],['--suffix=x','abc'],['-p',root,'/fooXXX'],['-t','a/bXXX'],['-q','absent/aXXX'],['absent/aXXX']]){
  printed='';assert.deepEqual(await mktemp(args,io,env),native('mktemp',args,root,env),args.join(' '));assert.equal(printed,'');
 }
 for(const args of [[],['-d'],['-u'],['name.XXX'],['-d','dir.XXXX'],['-u','--suffix=.txt','name.XXXX'],['-p',root,'name.XXXX'],['-t','name.XXXX'],['--tmpdir','name.XXXX'],['-dp'+root,'dir.XXX']]){
  printed='';const n=native('mktemp',args,root,env),a=await mktemp(args,io,env);assert.equal(a.status,n.status,args.join(' '));assert.equal(a.stderr,n.stderr);
  const np=n.stdout.trimEnd(),ap=printed.trimEnd();
  // Normalize only the exact X run, not a random lowercase run that
  // might accidentally make the preceding literal prefix match.
  const template=args.find(v=>/X{3,}$/.test(v))??'tmp.XXXXXXXXXX';
  const count=template.match(/X{3,}$/)[0].length,suffix=args.includes('--suffix=.txt')?'.txt':'';
  const shape=p=>{const end=p.length-suffix.length,start=end-count;assert.ok(p.endsWith(suffix));assert.match(p.slice(start,end),new RegExp('^[A-Za-z0-9]{'+count+'}$'));return p.slice(0,start)+'X'.repeat(count)+p.slice(end);};
  assert.equal(np.length,ap.length);assert.equal(shape(np),shape(ap));
  if(args.includes('-u')){await assert.rejects(lstat(path(ap)),{code:'ENOENT'});await assert.rejects(lstat(path(np)),{code:'ENOENT'});}
  else {const x=await lstat(path(np)),y=await lstat(path(ap));assert.equal(x.mode,y.mode);assert.equal(x.isDirectory(),y.isDirectory());}
 }
 const calls=[];const name=await tryTempname('xXXX',0,3,()=>0n,async n=>{calls.push(n);if(calls.length===1)throw Object.assign(Error(),{code:'EEXIST'});});assert.equal(name,'xaaa');assert.equal(calls.length,2);
 printed='';const bad={...io,writeName:async n=>{printed=n;throw Object.assign(Error(),{code:'ENOSPC'});}};assert.equal((await mktemp(['cleanup.XXX'],bad,env)).status,1);await assert.rejects(lstat(path(printed.trimEnd())),{code:'ENOENT'});
});
test('sync native per-file oracle, provider dispatch for global and mount sync',async t=>{
 const root=await mkdtemp(join(tmpdir(),'vibe-sync-'));t.after(()=>rm(root,{recursive:true,force:true}));await writeFile(join(root,'file'),'data');
 const calls=[];const io={sync:async()=>{calls.push('global');},open:async(p,flags)=>{const f=await open(join(root,p),flags);let current=flags;return {getFlags:async()=>current,setFlags:async n=>{current=n;},fsync:()=>f.sync(),fdatasync:()=>f.datasync(),syncfs:async()=>{calls.push('mount');},close:()=>f.close()};}};
 for(const args of [['--help'],['--version'],['--bad'],['-d'],['-df'],['file'],['-d','file'],['absent'],['file','absent'],['-d','absent']])assert.deepEqual(await sync(args,io),native('sync',args,root),args.join(' '));
 assert.equal((await sync([],io)).status,0);assert.equal((await sync(['-f','file'],io)).status,0);assert.deepEqual(calls,['global','mount']);
});
