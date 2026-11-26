// Exercise the actual staged and runtime-patched vendor interpreter and
// runOnce across independent commands. Files exist only in an in-memory FS.
import assert from 'node:assert/strict';
import {createDshUnit} from './readline/dsh-unit.mjs';
const cwd='/home/user/dsh-rm-probe';
const {bash,runOnce,stdout,stderr}=createDshUnit(cwd,{[cwd+'/nested/seed']:'x'});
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
