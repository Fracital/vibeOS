import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeCoreutilsEnabled,nativeCoreutilsDisabled,defaultUserlandFiles,publishUserlandFiles} from './publication.ts';
import {CommandRegistry} from './registry.ts';
test('coreutils opt-in is off by default, explicit override wins over native-all',()=>{
 for(const s of ['', '?native-coreutils=0','?native-coreutils=true','?native-all=0','?native-all=1&native-coreutils=0','?native-all=1&native-coreutils='])assert.equal(nativeCoreutilsEnabled(s),false,s);
 for(const s of ['?native-coreutils=1','?native-all=1','?native-all=0&native-coreutils=1'])assert.equal(nativeCoreutilsEnabled(s),true,s);
});
function fixture(){
 const paths=new Map(),binaries=new Map(),aliases=new Map(),calls=[];
 const vfs={
  async lstat(path){const s=paths.get(path);if(!s)throw Object.assign(Error('missing'),{code:'ENOENT'});return s;},
  async chmod(path,mode){paths.get(path).mode=mode;},
  async chown(path,uid,gid){Object.assign(paths.get(path),{uid,gid});}
 };
 const fs={
  async mkdir(path){calls.push(['mkdir',path]);paths.set(path,{isDirectory:true,isSymlink:false,uid:1000,gid:1000,mode:0o755});},
  async writeFileBytes(path,bytes){calls.push(['write',path]);paths.set(path,{isDirectory:false,isSymlink:false,uid:1000,gid:1000,mode:0o644,bytes});}
 };
 const manager={
  hasBinary:path=>binaries.has(path)||aliases.has(path),
  registerBinary:(path,source)=>binaries.set(path,source),
  registerAlias:(path,target)=>aliases.set(path,target)
 };
 return {paths,binaries,aliases,calls,vfs,fs,manager};
}
const registry=new CommandRegistry();
registry.registerCommand('factor',{run:()=>0},{upstream:'coreutils'});
registry.registerCommand('native',{run:()=>0},{upstream:'fixture'});
const files=registry.files({native:{script:'native.js',factory:'native'}});
test('publish real root-owned executable and synthetic PATH alias; native collision stays native',async()=>{
 const f=fixture();
 const names=await publishUserlandFiles(files,f.manager,f.fs,f.vfs);
 assert.deepEqual([...names],['factor']);
 assert.deepEqual(f.calls,[['mkdir','/usr'],['mkdir','/usr/bin'],['write','/usr/bin/factor']]);
 const installed=f.paths.get('/usr/bin/factor');
 assert.deepEqual([installed.uid,installed.gid,installed.mode],[0,0,0o755]);
 assert.deepEqual(installed.bytes,files[0].bytes);
 assert.equal(f.binaries.get('/usr/bin/factor'),new TextDecoder().decode(files[0].bytes));
 assert.equal(f.aliases.get('/bin/factor'),'/usr/bin/factor');
 assert.equal(f.paths.has('/usr/bin/native'),false);
 assert.equal(f.aliases.has('/bin/native'),false);
});
test('preexisting executable or symlink cannot be overwritten; invalid paths fail before mutations',async()=>{
 for(const preexisting of [{isSymlink:true},{isSymlink:false}]){
  const f=fixture();f.paths.set('/usr/bin/factor',preexisting);
  await assert.rejects(publishUserlandFiles(files,f.manager,f.fs,f.vfs),/already exists/);
  assert.deepEqual(f.calls,[]);
 }
 const f=fixture();await assert.rejects(publishUserlandFiles([{...files[0],path:'/usr/bin/../x'}],f.manager,f.fs,f.vfs),/Invalid/);
 assert.deepEqual(f.calls,[]);
 const g=fixture();g.paths.set('/usr',{isDirectory:true,isSymlink:true,mode:0o755,uid:0});
 await assert.rejects(publishUserlandFiles(files,g.manager,g.fs,g.vfs),/Unsafe/);
 assert.deepEqual(g.calls,[]);
});
test('shell resolver uses a per-invocation command map and leaves flags-off source unchanged',async()=>{
 const {patchUserlandShellResolver}=await import('./publication.ts');
 const source='async function resolveCommand(ctx,commandName,pathOverride){return {handler:ctx.commands.get(commandName.split("/").at(-1)),pathOverride}}';
 assert.equal(patchUserlandShellResolver(source,new Set()),source);
 const handler={port:true};
 const resolve=new Function('globalThis',patchUserlandShellResolver(source,new Set(['factor']))+';return resolveCommand;')({__vibeHostCommand:name=>name==='factor'?handler:undefined});
 const ctx={commands:new Map([['other',{stock:true}]])};
 for(const name of ['factor','/bin/factor','/usr/bin/factor'])assert.equal((await resolve(ctx,name,'/bin')).handler,handler);
 assert.equal(ctx.commands.has('factor'),false);
 for(const name of ['/tmp/factor','./factor','/usr/bin/../bin/factor'])assert.equal((await resolve(ctx,name)).handler,undefined);
 assert.deepEqual((await resolve(ctx,'other')).handler,{stock:true});
 assert.throws(()=>patchUserlandShellResolver('changed',new Set(['factor'])),/ABI changed/);
});
test('new resolver uses real caller PATH and defers to an existing resolution',async()=>{
 const {extendPublishedUserlandResolver,patchUserlandShellResolver}=await import('./publication.ts');
 const source='globalThis.__vibeHostCommand=(name,ctx,pathOverride)=>globalThis.lookup(name,ctx,pathOverride);async function resolveCommand(ctx,commandName,pathOverride){return {stock:true}}';
 const ctx={state:{cwd:'/home/user',env:new Map([['PATH','/tmp:/bin']])}},calls=[];
 const resolve=new Function('globalThis',patchUserlandShellResolver(source,new Set(['factor']))+';return resolveCommand;')({lookup(name,c,p){calls.push([name,c,p]);return {path:'/usr/bin/factor'};}});
 assert.equal((await resolve(ctx,'/usr/bin/factor','/usr/bin')).path,'/usr/bin/factor');
 assert.deepEqual(calls,[['/usr/bin/factor',ctx,'/usr/bin']]);
 assert.equal((await resolve(ctx,'factor')).path,'/usr/bin/factor');
 assert.deepEqual(calls.at(-1),['factor',ctx,'/tmp:/bin']);
 assert.deepEqual(await resolve(ctx,'/tmp/factor'),{stock:true});
 const table={'vibe.commands.resolve':(m,send)=>send(m.name==='other'?{value:{path:'/bin/other'}}:{value:null})};
 const manager={hasBinary:path=>['/usr/bin/factor','/bin/factor','/bin/other'].includes(path)};
 const vfs={async stat(path,caller){assert.deepEqual(caller,{pid:42});if(path==='/tmp/factor')return {isFile:true,mode:0o755};throw Object.assign(Error('missing'),{code:'ENOENT'});}};
 const {posix}=await import('node:path');
 extendPublishedUserlandResolver(table,new Set(['factor']),manager,vfs,posix.normalize,42);
 const call=(name,PATH)=>new Promise(resolve=>table['vibe.commands.resolve']({name,cwd:'/home/user',env:{PATH}},resolve));
 assert.deepEqual(await call('factor','/usr/bin:/bin'),{value:{path:'/usr/bin/factor',command:'/usr/bin/factor',args:[]}});
 assert.deepEqual(await call('/bin/factor','/tmp'),{value:{path:'/bin/factor',command:'/bin/factor',args:[]}});
 assert.deepEqual(await call('factor','/tmp:/bin'),{value:null});
 assert.deepEqual(await call('/tmp/factor','/bin'),{value:null});
 assert.deepEqual(await call('other','/bin'),{value:{path:'/bin/other'}});
});

test('default publication holds commands that replace a default program',()=>{
 for(const s of ['?native-coreutils=0','?native-all=0','?native-all=1&native-coreutils=0'])assert.equal(nativeCoreutilsDisabled(s),true,s);
 for(const s of ['','?native-coreutils=1','?native-all=0&native-coreutils=1','?native-coreutils=true'])assert.equal(nativeCoreutilsDisabled(s),false,s);
 const file=name=>({path:'/usr/bin/'+name,mode:0o100755,bytes:new Uint8Array()});
 assert.deepEqual(defaultUserlandFiles([file('free'),file('stty'),file('uptime')]).map(f=>f.path),['/usr/bin/free','/usr/bin/uptime']);
});
