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
const {envInvocation,executablePath,nodeScript,resolveShellExecutable}=await import(url(source.replace("'./guestFs'",JSON.stringify(url(stub)))));
const scripts=new Map([['/usr/bin/vibeBrowser','#!/usr/bin/env node\nprocess.exit(0)'],['/tmp/custom/node','#!/bin/node\nprocess.exit(1)']]);
const registry={hasBinary:path=>['/bin/node','/bin/env','/usr/bin/env'].includes(path)};
const fs={
 async stat(path){if(!scripts.has(path))throw Object.assign(Error('ENOENT'),{code:'ENOENT'});return {isFile:true,mode:0o100755};},
 async openHandle(path){return {handle:path};},
 async readHandle(handle,max){const bytes=new TextEncoder().encode(scripts.get(handle)).slice(0,max);return {bytes,bytesRead:bytes.length};},
 async closeHandle(){}
};
test('env searches guest PATH and retains explicit arguments and environment',async()=>{
 const env={PATH:'/usr/bin:/bin',X:'1'};
 assert.equal(await executablePath(fs,registry,'vibeBrowser','/tmp',env),'/usr/bin/vibeBrowser');
 assert.deepEqual(await nodeScript(fs,registry,'/usr/bin/vibeBrowser',['--help'],'/tmp',env),{command:'/bin/node',args:['/usr/bin/vibeBrowser','--help'],env});
 assert.deepEqual(await envInvocation(fs,registry,['-u','X','Y=2','node','/usr/bin/vibeBrowser','--help'],'/tmp',env),{command:'/bin/node',args:['/usr/bin/vibeBrowser','--help'],env:{PATH:env.PATH,Y:'2'}});
 assert.deepEqual(await envInvocation(fs,registry,['-i','A=B'],'/tmp',env),{env:{A:'B'}});
 assert.equal(await executablePath(fs,registry,'node','/tmp',{PATH:'/tmp/custom:/bin'}),'/tmp/custom/node');
 await assert.rejects(envInvocation(fs,registry,['node'],'/tmp',{PATH:'/missing'}),{code:'ENOENT'});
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
