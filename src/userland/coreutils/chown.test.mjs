import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, stat, lstat, readdir, open, mkdir, symlink, chown,lchown } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { registerHooks } from 'node:module';
registerHooks({resolve(s,c,n){if(/^\.\/(common|userspec|chown-core)$/.test(s))return n(s+'.ts',c);return n(s,c);}});
const {main}=await import('./chown.ts');
const {restricted_chown}=await import('./chown-core.ts');
const getent=(db,key)=>spawnSync('getent',[db,String(key)],{encoding:'utf8'}).stdout.trim().split(':');
const uid=process.getuid(),gid=process.getgid();
test('chown and chgrp GNU 9.7 CLI, file tree and restricted ownership',async t=>{
 const root=await mkdtemp(join(tmpdir(),'vibe-chown-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const a=join(root,'native'),b=join(root,'port');
 for(const dir of [a,b]){await mkdir(dir);await mkdir(join(dir,'tree'));await writeFile(join(dir,'tree','file'),'x');await symlink('tree',join(dir,'link'));await symlink('missing',join(dir,'dangling'));}
 const handles=new Map();const p=path=>path.startsWith('/')?path:join(b,path);
 const convert=s=>({uid:Number(s.uid),gid:Number(s.gid),mode:Number(s.mode),dev:s.dev,ino:s.ino});
 const io={getpwnam:async n=>{const x=getent('passwd',n);return x.length>3?{uid:Number(x[2]),gid:Number(x[3])}:undefined;},getgrnam:async n=>{const x=getent('group',n);return x.length>2?{gid:Number(x[2])}:undefined;},getpwuid:async n=>getent('passwd',n)[0]||undefined,getgrgid:async n=>getent('group',n)[0]||undefined,stat:path=>stat(p(path),{bigint:true}).then(convert),lstat:path=>lstat(p(path),{bigint:true}).then(convert),readdir:path=>readdir(p(path)),open:async(path,w,d)=>{const f=await open(p(path),(w?constants.O_WRONLY:constants.O_RDONLY)|constants.O_NONBLOCK|(d?constants.O_DIRECTORY:0));handles.set(f.fd,f);return f.fd;},fstat:fd=>handles.get(fd).stat({bigint:true}).then(convert),fchown:(fd,u,g)=>handles.get(fd).chown(u,g),close:async fd=>{await handles.get(fd).close();handles.delete(fd);},chown:(path,u,g,follow)=> (follow?chown:lchown)(p(path),u,g)};
 const cases=[['chown',['--help']],['chgrp',['--help']],['chown',['--version']],['chgrp',['--version']],['chown',[]],['chgrp',[String(gid)]],['chown',['--bogus']],['chown',['--from=invalid','--help']],['chown',['-R','--dereference']],['chown',['invalid','tree']],['chown',['root:invalid','tree']],['chown',['+4294967295','tree']],['chown',['+123456:','tree']],['chown',['-v',String(uid),'tree']],['chown',['-v',`+${uid}:+${gid}`,'tree']],['chown',['-v',`:${gid}`,'tree']],['chgrp',['-v',String(gid),'tree']],['chown',['-v',':','tree']],['chown',['-c',String(uid),'tree']],['chown',['-v','--from=+123456',String(uid),'tree']],['chown',['-v',`--from=+${uid}:+${gid}`,String(uid),'tree']],['chown',['-v','--reference=tree','tree/file']],['chgrp',['-v','--reference=tree','tree/file']],['chown',['-v',String(uid),'missing']],['chgrp',['-v',String(gid),'missing']],['chown',['-fv',String(uid),'missing']],['chown',['-v',String(uid),'dangling']],['chown',['-hv',String(uid),'dangling']],['chown',['-Rv',String(uid),'tree']],['chown',['-RHv',String(uid),'link']],['chown',['-RPv',String(uid),'link']],['chown',['-RLv',String(uid),'link']],['chown',['-R','--preserve-root',String(uid),'/']],['chown',['-v','root','tree/file']],['chgrp',['-v','root','tree/file']]];
 for(const [program,args] of cases)await t.test(program+' '+JSON.stringify(args),async()=>{
  const native=spawnSync(program,args,{cwd:a,env:{...process.env,LC_ALL:'C'}});
  const actual=await main(program,args,io);
  // Upstream reads an uninitialized stat buffer on failed dereference.
  // Never reproduce random stack data; compare the deterministic fields.
  if(args.includes('dangling')&&args.includes('-v')) {
   assert.equal(actual.stderr,native.stderr.toString());assert.equal(actual.status,native.status);
   assert.match(native.stdout.toString(),new RegExp("^failed to change ownership of 'dangling' (?:from .* )?to "+uid+"\\n$"));
   assert.equal(actual.stdout,"failed to change ownership of 'dangling' to "+uid+"\n");
  } else assert.deepEqual(actual,{stdout:native.stdout.toString(),stderr:native.stderr.toString(),status:native.status});
  assert.equal(handles.size,0);
 });
});
test('restricted_chown refuses inode replacement and closes descriptor',async()=>{
 let changed=false,closed=false;const st={mode:0o100644,uid:1000,gid:1000,dev:1n,ino:2n};
 const result=await restricted_chown('x',st,123,-1,1000,-1,{open:async()=>3,fstat:async()=>({...st,ino:3n}),fchown:async()=>{changed=true;},close:async()=>{closed=true;}});
 assert.equal(result.status,'inode-changed');assert.equal(changed,false);assert.equal(closed,true);
});
