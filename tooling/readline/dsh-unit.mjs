// Load the exact staged and runtime-patched vendor interpreter in a test-only VM.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {patchDuskShell} from '../patch-dusk-shell.mjs';
import {patchDuskBackend} from '../patch-dusk-backend.mjs';
const source=readFileSync(new URL('../../src/dom/kernel.ts',import.meta.url),'utf8');
const staged=patchDuskShell(patchDuskBackend(readFileSync(new URL('../../node_modules/@nightnetwork/dusk/lib/duskjs.js',import.meta.url),'utf8')).patched).patched;
const start=source.indexOf('const shellPrelude = '),end=source.indexOf('\nlet booting:',start);
assert.ok(start>=0&&end>start);
const patch=new Function(ts.transpileModule(source.slice(start,end)+'\nreturn patchShellSource;',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)();
let shell=patch(vm.runInNewContext(staged.match(/^const dshBinarySource = (.*);$/m)[1]),'/bin/dsh');
const entry='procRec.__mainPromise=main();procRec.__mainPromise.catch(()=>{});';
assert.equal(shell.split(entry).length,2);
shell=shell.replace(entry,'globalThis.testAPI={Bash,runOnce};');
export function createDshUnit(cwd,files={}) {
 const stdout=[],stderr=[];
 const proc={cwd:()=>cwd,env:{PWD:cwd,HOME:'/home/user',PATH:'/usr/bin:/bin'},stdout:{write:x=>stdout.push(String(x))},stderr:{write:x=>stderr.push(String(x))}};
 const context=vm.createContext({process:proc,TextEncoder,TextDecoder,URL,URLSearchParams,Buffer,Uint8Array,ArrayBuffer,DataView,performance,AbortController,setTimeout,clearTimeout,setInterval,clearInterval,console,
  ipc:{send:msg=>({value:msg.f==="tty.isatty"?[0,1,2].includes(msg.fd):null})}});
 new vm.Script(shell).runInContext(context);
 const {Bash,runOnce}=context.testAPI;
 const bash=new Bash({cwd,files,defenseInDepth:false});
 return {context,bash,runOnce:(bash,line,stdin)=>runOnce(bash,line,stdin,[],"dsh",true),stdout,stderr};
}
