// Test the actual TypeScript resolver without compiling the desktop.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=readFileSync(new URL('../src/dom/guestExec.ts',import.meta.url),'utf8');
const normalizer=readFileSync(new URL('../src/dom/guestFs.ts',import.meta.url),'utf8');
// Extract the exact pure normalizer and provide its existing error helper.
const start=normalizer.indexOf('export const normalizePath = ');
const end=normalizer.indexOf('\n};',start)+3;
const stub='const fsError=(code,syscall,path)=>Object.assign(Error(code+":"+path),{code});\n'+normalizer.slice(start,end);
const transpile=text=>ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const url=text=>'data:text/javascript;base64,'+Buffer.from(transpile(text)).toString('base64');
const {envInvocation,executablePath,nodeScript,shebangScript,resolveShellExecutable}=await import(url(source.replace("'./guestFs'",JSON.stringify(url(stub)))));
const scripts=new Map([
 ['/usr/bin/vibeBrowser','#!/usr/bin/env node\nprocess.exit(0)'],
 ['/tmp/custom/node','#!/bin/node\nprocess.exit(1)'],
 ['/home/user/envpy','#!/usr/bin/env python3\nprint("hi")\n'],
 ['/home/user/abspy','#!/usr/bin/python3\nprint("hi")\n'],
 ['/home/user/binpy','#!/bin/python3\nprint("hi")\n'],
 ['/home/user/plainpy','#!/usr/bin/python\nprint("hi")\n'],
 ['/home/user/run.sh','#!/bin/sh\necho hi\n'],
 ['/home/user/strict.sh','#!/bin/sh -e\necho hi\n'],
 ['/home/user/unitpy','#!/usr/bin/python3 -u\nprint("hi")\n'],
 ['/home/user/noshebang','echo plain\n'],
 ['/home/user/unknown','#!/opt/weird/thing --flag\n'],
]);
const registry={hasBinary:path=>['/bin/node','/bin/env','/usr/bin/env','/bin/python3','/bin/python','/bin/sh'].includes(path)};
const fs={
 async stat(path){if(!scripts.has(path))throw Object.assign(Error('ENOENT'),{code:'ENOENT'});return {isFile:true,mode:0o100755};},
 async openHandle(path){return {handle:path};},
 async readHandle(handle,max){const bytes=new TextEncoder().encode(scripts.get(handle)).slice(0,max);return {bytes,bytesRead:bytes.length};},
 async closeHandle(){}
};
test('env searches guest PATH and retains explicit arguments and environment',async()=>{
 const env={PATH:'/usr/bin:/bin',X:'1'};
 assert.equal(await executablePath(fs,registry,'vibeBrowser','/tmp',env),'/usr/bin/vibeBrowser');
 assert.deepEqual(await shebangScript(fs,registry,'/usr/bin/vibeBrowser',['--help'],'/tmp',env),{command:'/bin/node',args:['/usr/bin/vibeBrowser','--help'],env});
 assert.deepEqual(await envInvocation(fs,registry,['-u','X','Y=2','node','/usr/bin/vibeBrowser','--help'],'/tmp',env),{command:'/bin/node',args:['/usr/bin/vibeBrowser','--help'],env:{PATH:env.PATH,Y:'2'}});
 assert.deepEqual(await envInvocation(fs,registry,['-i','A=B'],'/tmp',env),{env:{A:'B'}});
 assert.equal(await executablePath(fs,registry,'node','/tmp',{PATH:'/tmp/custom:/bin'}),'/tmp/custom/node');
 await assert.rejects(envInvocation(fs,registry,['node'],'/tmp',{PATH:'/missing'}),{code:'ENOENT'});
});

test('shebang scripts resolve node, python3, python and sh, env and direct, with the optional argument',async()=>{
 const env={PATH:'/usr/bin:/bin'};
 // python3 through env, an absolute path, and the /bin path all reach /bin/python3.
 assert.deepEqual(await shebangScript(fs,registry,'/home/user/envpy',['a','b'],'/home/user',env),{command:'/bin/python3',args:['/home/user/envpy','a','b'],env});
 assert.deepEqual(await shebangScript(fs,registry,'/home/user/abspy',[],'/home/user',env),{command:'/bin/python3',args:['/home/user/abspy'],env});
 assert.deepEqual(await shebangScript(fs,registry,'/home/user/binpy',[],'/home/user',env),{command:'/bin/python3',args:['/home/user/binpy'],env});
 // python (python2-style name) maps to /bin/python.
 assert.deepEqual(await shebangScript(fs,registry,'/home/user/plainpy',[],'/home/user',env),{command:'/bin/python',args:['/home/user/plainpy'],env});
 // sh, and an sh with the single optional shebang argument preserved before the script path.
 assert.deepEqual(await shebangScript(fs,registry,'/home/user/run.sh',['x'],'/home/user',env),{command:'/bin/sh',args:['/home/user/run.sh','x'],env});
 assert.deepEqual(await shebangScript(fs,registry,'/home/user/strict.sh',['x'],'/home/user',env),{command:'/bin/sh',args:['-e','/home/user/strict.sh','x'],env});
 // a direct interpreter path may also carry the single optional argument.
 assert.deepEqual(await shebangScript(fs,registry,'/home/user/unitpy',[],'/home/user',env),{command:'/bin/python3',args:['-u','/home/user/unitpy'],env});
 // a file without a shebang, and one naming an unsupported interpreter, fall back to the shell.
 assert.equal(await shebangScript(fs,registry,'/home/user/noshebang',[],'/home/user',env),null);
 assert.equal(await shebangScript(fs,registry,'/home/user/unknown',[],'/home/user',env),null);
 // a registered binary is never treated as a script.
 assert.equal(await shebangScript(fs,registry,'/bin/python3',[],'/home/user',env),null);
 // the shell resolver routes a python3 shebang to the spawnable interpreter.
 const r={...registry,isShellWrapper:()=>false};
 assert.deepEqual(await resolveShellExecutable(fs,r,'/home/user/envpy','/home/user',env),{path:'/home/user/envpy',command:'/bin/python3',args:['/home/user/envpy']});
 // env PROG resolves PROG on PATH and keeps PROG's own leading arguments.
 assert.deepEqual(await envInvocation(fs,registry,['python3','/home/user/abspy'],'/home/user',env),{command:'/bin/python3',args:['/home/user/abspy'],env});
});

test('registered PATH executable wins for every name, generated wrappers fall back',async()=>{
 const entries=new Set(['/usr/bin/python3','/usr/bin/node','/usr/bin/echo','/bin/echo','/bin/node','/bin/python3','/bin/cat']);
 const r={hasBinary:path=>entries.has(path),isShellWrapper:path=>path==='/bin/cat'||path==='/bin/echo'};
 for(const name of ['python3','node','echo']){
  const path='/usr/bin/'+name;
  assert.deepEqual(await resolveShellExecutable(fs,r,name,'/tmp',{PATH:'/usr/bin:/bin'}),{path,command:path,args:[]});
 }
 assert.equal(await resolveShellExecutable(fs,r,'cat','/tmp',{PATH:'/usr/bin:/bin'}),null);
 assert.equal(await resolveShellExecutable(fs,r,'echo','/tmp',{PATH:'/bin:/usr/bin'}),null);
 assert.deepEqual(await resolveShellExecutable(fs,r,'node','/tmp',{PATH:'/bin:/usr/bin'}),{path:'/bin/node',command:'/bin/node',args:[]});
 assert.equal(await resolveShellExecutable(fs,r,'missing','/tmp',{PATH:'/usr/bin:/bin'}),null);
});

// Exercise the exact classifier added to the pinned Dusk ProcessManager.
// The stock map contains both handwritten legacy binaries and generated
// wrappers; a name alone cannot distinguish a real replacement.
test('Dusk legacy rm/ls adapters win over stock stubs; genuine overrides win over adapters',async()=>{
 const {patchDuskBackend}=await import('./patch-dusk-backend.mjs');
 const vendor=readFileSync(new URL('../node_modules/@nightnetwork/dusk/lib/duskjs.js',import.meta.url),'utf8');
 const patched=patchDuskBackend(vendor).patched;
 const a=patched.indexOf('const BUILTIN_BINARIES = {');
 const b=patched.indexOf('const createSocketRegistry =',a);
 assert.ok(a>=0&&b>a);
 const predicate=patched.match(/^  isShellWrapper\(name\) \{.*\}$/m)?.[0];
 const elide=patched.slice(patched.indexOf('  maybeElideJshWrapper(cmd, args) {'),patched.indexOf('  resolveAlias(cmd, args) {'));
 assert.ok(predicate&&elide);
 const {stock,methods}=new Function(patched.slice(a,b)+'\nreturn {stock:BUILTIN_BINARIES,methods:{'+predicate+','+elide+'}};')();
 const binaries=new Map(Object.entries(stock)),hostBinaries=new Map(),streamingHostBinaries=new Map(),aliases=new Map();
 const manager={...methods,binaries,hostBinaries,streamingHostBinaries,aliases,
  resolveAlias(name,args){const a=aliases.get(name);return a?{cmd:a,args}:{cmd:name,args}},
  hasBinary(path){return binaries.has(path)||hostBinaries.has(path)||streamingHostBinaries.has(path)||aliases.has(path)}
 };
 const env={PATH:'/usr/bin:/bin'},cwd='/home/user/dsh-rm-probe';
 for(const name of ['rm','ls','cat','touch','mkdir','grep','echo','pwd']){
  assert.equal(manager.isShellWrapper('/bin/'+name),true,name);
  assert.equal(await resolveShellExecutable(fs,manager,name,cwd,env),null,name);
 }
 assert.deepEqual(manager.maybeElideJshWrapper('/bin/grep',['x']),{cmd:'/bin/dsh',args:['-c',"grep 'x'"]});
 // Confirm the actual old stub passed an unresolved relative name. No
 // filesystem mutation: __fs is a recorder, not the real guest filesystem.
 const operands=[];
 new Function('process','__fs',stock['/bin/rm'])({argv:['rm','-f','name'],stderr:{write:()=>{}},exit:()=>assert.fail('unexpected exit')},{rm:p=>operands.push(p)});
 assert.deepEqual(operands,['name']);
 // A true registered replacement, even at the stock path, must still run.
 binaries.set('/bin/rm','replacement');binaries.set('/bin/grep','replacement');
 for(const name of ['rm','grep']){
  const path='/bin/'+name;
  assert.equal(manager.isShellWrapper(path),false);
  assert.deepEqual(await resolveShellExecutable(fs,manager,name,cwd,env),{path,command:path,args:[]});
 }
 assert.deepEqual(manager.maybeElideJshWrapper('/bin/grep',['x']),{cmd:'/bin/grep',args:['x']});
 streamingHostBinaries.set('/bin/ls',()=>{});assert.equal(manager.isShellWrapper('/bin/ls'),false);
 hostBinaries.set('/usr/bin/rm',()=>{});assert.deepEqual(await resolveShellExecutable(fs,manager,'rm',cwd,env),{path:'/usr/bin/rm',command:'/usr/bin/rm',args:[]});
});

// A native descriptor is visible in synthetic /bin but is not JS source.
// Use the actual staged implementation, not a second filesystem model.
test('BusyBox native launchers are executable descriptor data, never JS source',async()=>{
 const {patchDuskBackend}=await import('./patch-dusk-backend.mjs');
 const vendor=readFileSync(new URL('../node_modules/@nightnetwork/dusk/lib/duskjs.js',import.meta.url),'utf8');
 const patched=patchDuskBackend(vendor).patched;
 const method=patched.match(/^  registerNativeDescriptor\(path, source\) \{.*\}$/m)?.[0];
 const a=patched.indexOf('const buildSyntheticBin ='),b=patched.indexOf('const formatProcStatus =',a);
 assert.ok(method&&a>=0&&b>a);
 const {buildSyntheticBin,registerNativeDescriptor}=new Function('norm','staticStat','enotEnt','enotDir','erofs','syntheticByteStubs',patched.slice(a,b)+'\nreturn {buildSyntheticBin,registerNativeDescriptor:({'+method+'}).registerNativeDescriptor};')(
  s=>s, (isFile,isDirectory)=>({isFile,isDirectory,size:0}),s=>Error('ENOENT '+s),s=>Error('ENOTDIR '+s),s=>Error('EROFS '+s),()=>({}));
 const registered=new Set(['/bin/busybox','/bin/stty','/bin/ls']);
 const pm={registerNativeDescriptor,hasBinary:p=>registered.has(p),listBinaries:()=>[...registered],
  getBinarySource:p=>p==='/bin/ls'?'stock ls':undefined,loadBinarySource:async()=>undefined};
 const fs=buildSyntheticBin(pm),descriptor='#!vibeos-wasm busybox\n';
 for(const path of ['/bin/busybox','/bin/stty']){
  pm.registerNativeDescriptor(path,descriptor);
  assert.equal(await fs.readFile(path.slice(4)),descriptor);
  assert.deepEqual(await fs.stat(path.slice(4)),{isFile:true,isDirectory:false,size:22});
  assert.equal(pm.getBinarySource(path),undefined);
  assert.equal(await fs.exists(path.slice(4)),true);
 }
 assert.equal(await fs.readFile('/ls'),'stock ls');
 assert.throws(()=>pm.registerNativeDescriptor('/bin/absent',descriptor),/invalid/);
 assert.throws(()=>pm.registerNativeDescriptor('/bin/ls','bad'),/invalid/);
 await assert.rejects(fs.writeFile('/busybox','replacement'),/EROFS/);
 const r={hasBinary:pm.hasBinary,isShellWrapper:p=>p==='/bin/ls'};
 assert.deepEqual(await resolveShellExecutable({stat:()=>Promise.reject(Object.assign(Error('ENOENT'),{code:'ENOENT'}))},r,'stty','/home/user',{PATH:'/usr/bin:/bin'}),{path:'/bin/stty',command:'/bin/stty',args:[]});
});
