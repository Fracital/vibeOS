// Compare individual runOnce invocations with separate real Bash PTY
// prompts. Do not duplicate the interpreter or hardcode a shell option table.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createDshUnit} from './readline/dsh-unit.mjs';
const oracle=JSON.parse(execFileSync('python3',[fileURLToPath(new URL('./readline/capture-options-oracle.py',import.meta.url))],{encoding:'utf8'}));
const cwd='/home/user/dsh-options-probe';
const {context,bash,runOnce,stdout,stderr}=createDshUnit(cwd,{[cwd+'/seed']:'x'});
for(const {line,output,status,exits} of oracle.cases){
 stdout.length=stderr.length=0;
 context.__vibeTty.exit=false;
 const code=await runOnce(bash,line,'');
 assert.equal(stdout.join('')+stderr.join(''),output,line+' output');
 assert.equal(code,status,line+' status');
 assert.equal(!!context.__vibeTty.exit,exits,line+' shell exit');
 if(!exits){
  stdout.length=stderr.length=0;
  await runOnce(bash,'echo $?','');
  assert.equal(stdout.join(''),status+'\n',line+' next prompt status');
 }
}
console.log('PASS '+oracle.cases.length+'/'+oracle.cases.length+' separate prompts against '+oracle.version+' (output, status, exit)');
