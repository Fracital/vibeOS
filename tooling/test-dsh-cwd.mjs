// Exercise the actual staged and runtime-patched vendor interpreter and
// runOnce across independent commands. Files exist only in an in-memory FS.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {patchDuskShell} from './patch-dusk-shell.mjs';
import {patchDuskBackend} from './patch-dusk-backend.mjs';
const source=readFileSync(new URL('../src/dom/kernel.ts',import.meta.url),'utf8');
const staged=patchDuskShell(patchDuskBackend(readFileSync(new URL('../node_modules/@nightnetwork/dusk/lib/duskjs.js',import.meta.url),'utf8')).patched).patched;
const start=source.indexOf('const shellPrelude = '),end=source.indexOf('\nlet booting:',start);
assert.ok(start>=0&&end>start);
const patch=new Function(ts.transpileModule(source.slice(start,end)+'\nreturn patchShellSource;',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)();
let shell=patch(vm.runInNewContext(staged.match(/^const dshBinarySource = (.*);$/m)[1]),'/bin/dsh');
const entry='procRec.__mainPromise=main();procRec.__mainPromise.catch(()=>{});';
assert.equal(shell.split(entry).length,2);
shell=shell.replace(entry,'globalThis.testAPI={Bash,runOnce};');
const cwd='/home/user/dsh-rm-probe';
const stdout=[],stderr=[];
const proc={cwd:()=>cwd,env:{PWD:cwd,HOME:'/home/user',PATH:'/usr/bin:/bin'},stdout:{write:x=>stdout.push(String(x))},stderr:{write:x=>stderr.push(String(x))}};
const context=vm.createContext({process:proc,TextEncoder,TextDecoder,URL,URLSearchParams,Buffer,Uint8Array,ArrayBuffer,DataView,performance,AbortController,setTimeout,clearTimeout,setInterval,clearInterval,console,
 ipc:{send:()=>({value:null})}});
new vm.Script(shell).runInContext(context);
const {Bash,runOnce}=context.testAPI;
const bash=new Bash({cwd,files:{[cwd+'/nested/seed']:'x'},defenseInDepth:false});
const run=async(line,expected,status=0)=>{
 stdout.length=stderr.length=0;
 const code=await runOnce(bash,line,'');
 assert.equal(code,status,line+': '+stderr.join(''));
 assert.equal(stdout.join(''),expected,line);
 assert.equal(stderr.join(''),'',line);
};
await run('pwd',cwd+'\n');
await run('cd nested','');
await run('pwd',cwd+'/nested\n');
await run('pwd',cwd+'/nested\n');
await run('printf scratch > name','');
assert.equal(await bash.fs.readFile(cwd+'/nested/name'),'scratch');
await run('ls -l name',await (async()=>{const r=await bash.exec('ls -l name',{cwd:cwd+'/nested',env:{PWD:cwd+'/nested'}});return r.stdout})());
await run('rm -f name','');
assert.equal(await bash.fs.exists(cwd+'/nested/name'),false);
await run('PWD=/','');
await run('pwd',cwd+'/nested\n');
await run('cd -',cwd+'\n');
await run('pwd',cwd+'\n');
await run('(cd nested; pwd)',cwd+'/nested\n');
await run('pwd',cwd+'\n');
console.log('PASS actual patched runOnce: persistent cd, PWD assignment cannot chdir, cd -, subshell isolation, relative scratch rm');
