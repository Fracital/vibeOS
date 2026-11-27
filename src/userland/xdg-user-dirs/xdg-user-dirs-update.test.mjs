import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,mkdir,stat,readFile,writeFile,rename,rm,open,readdir} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const {main}=await import('./xdg-user-dirs-update.ts');
const defaults='DESKTOP=Desktop\nDOWNLOAD=Downloads\nMUSIC=Music\nDOCUMENTS=Documents\n';
const setup=async root=>{
 await mkdir(root);await mkdir(root+'/sys');await writeFile(root+'/sys/user-dirs.defaults',defaults);
 return {LC_ALL:'C',HOME:root,XDG_CONFIG_HOME:root+'/.config',XDG_CONFIG_DIRS:root+'/sys',PATH:'/usr/bin:/bin'};
};
const io=root=>({
 home:async()=>root,stat:async p=>{const s=await stat(p);return {isDirectory:s.isDirectory(),isFile:s.isFile()};},
 read:p=>readFile(p,'utf8'),mkdir:(p,mode)=>mkdir(p,{mode}),write:writeFile,
 async replace(p,s){const t=p+randomBytes(8).toString('hex');const fd=await open(t,'wx',0o600);try{await fd.writeFile(s);await fd.close();await rename(t,p);}catch(e){await fd.close().catch(()=>{});await rm(t,{force:true});throw e;}},
 locale:()=> 'C',codeset:()=> 'ANSI_X3.4-1968',translate:s=>s,convertFromUTF8:s=>s,supportsEncoding:s=>['UTF-8','UTF8','ANSI_X3.4-1968'].includes(s)
});
const tree=async (root,p='')=>{
 const entries=await readdir(root+p,{withFileTypes:true});const result={};
 for(const entry of entries){const path=p+'/'+entry.name;if(entry.isDirectory()){result[path]='dir';Object.assign(result,await tree(root,path));}else{const s=await stat(root+path);result[path]={content:(await readFile(root+path,'utf8')).replaceAll(root,'<HOME>'),mode:s.mode&0o777};}}
 return result;
};
test('xdg-user-dirs-update native bytes, file modes and directory tree',async t=>{
 const temp=await mkdtemp(join(tmpdir(),'vibe-xdg-'));t.after(()=>rm(temp,{recursive:true,force:true}));
 const a=temp+'/native',b=temp+'/port',ea=await setup(a),eb=await setup(b);
 const argsList=[['--help'],['--bad'],['--set','DESKTOP','relative'],[],['--set','DESKTOP','<HOME>/Desk $1'],['--set','MUSIC','/outside/music'],['--set','CUSTOM','<HOME>/folder\\name'],[],['--force'],['--dummy-output','<HOME>/dummy','--set','VIDEOS','<HOME>/Films']];
 for(const args of argsList){
  const aa=args.map(s=>s.replaceAll('<HOME>',a)),bb=args.map(s=>s.replaceAll('<HOME>',b));
  const n=spawnSync('/usr/bin/xdg-user-dirs-update',aa,{env:ea,cwd:a,encoding:'utf8'});
  const r=await main(bb,io(b),eb);
  assert.deepEqual({...r,stdout:r.stdout.replaceAll(b,'<HOME>'),stderr:r.stderr.replaceAll(b,'<HOME>')},{stdout:n.stdout.replaceAll(a,'<HOME>'),stderr:n.stderr.replaceAll(a,'<HOME>'),status:n.status},args.join(' '));
  assert.deepEqual(await tree(b),await tree(a),args.join(' '));
 }
});
test('disabled config, precedence, no default dirs, and save failure',async t=>{
 const temp=await mkdtemp(join(tmpdir(),'vibe-xdg-'));t.after(()=>rm(temp,{recursive:true,force:true}));
 const a=temp+'/native',b=temp+'/port',ea=await setup(a),eb=await setup(b);
 for(const root of [a,b])await writeFile(root+'/sys/user-dirs.conf','enabled=False\n');
 for(const args of [[],['--set','DESKTOP','/absolute'],[]]){
  const n=spawnSync('/usr/bin/xdg-user-dirs-update',args,{env:ea,cwd:a,encoding:'utf8'});
  assert.deepEqual(await main(args,io(b),eb),{stdout:n.stdout,stderr:n.stderr,status:n.status});
  assert.deepEqual(await tree(b),await tree(a));
 }
 for(const root of [a,b]){await writeFile(root+'/.config/user-dirs.conf','enabled=True\n');await rm(root+'/sys/user-dirs.defaults');}
 const n=spawnSync('/usr/bin/xdg-user-dirs-update',[],{env:ea,encoding:'utf8'});
 assert.deepEqual(await main([],io(b),eb),{stdout:n.stdout,stderr:n.stderr,status:n.status});
 const old=await readFile(b+'/.config/user-dirs.dirs','utf8');
 const r=await main(['--set','DESKTOP','/new'],{...io(b),replace:async()=>{throw Error('ENOSPC');}},eb);
 assert.equal(r.status,1);assert.equal(r.stderr,"Can't save user-dirs.dirs\n");assert.equal(await readFile(b+'/.config/user-dirs.dirs','utf8'),old);
});
