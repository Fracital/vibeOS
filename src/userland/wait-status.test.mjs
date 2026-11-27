import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {shellExitStatus} from '../dom/waitStatus.ts';
test('all normal native wait statuses become shell exit codes',()=>{
 for(let code=0;code<256;code++)assert.equal(shellExitStatus(code<<8),code);
});
test('native signal death and core flag, not exit code or stop notification',()=>{
 for(const signal of [1,2,3,6,9,11,13,15,19,31,64]){
  assert.equal(shellExitStatus(signal),128+signal);
  assert.equal(shellExitStatus(signal|128),128+signal);
 }
 for(const invalid of [-1,65536,NaN,1.5,0xffff,(19<<8)|0x7f])assert.throws(()=>shellExitStatus(invalid),RangeError);
});
test('real Linux waitpid oracle with isolated child processes',()=>{
 const r=spawnSync('python3',['-c',`import os,signal,json
out=[]
for code in (0,1,7,125,126,127,128,255):
 p=os.fork()
 if p==0: os._exit(code)
 _,status=os.waitpid(p,0)
 out.append([status,code])
for sig in (signal.SIGINT,signal.SIGTERM,signal.SIGKILL,signal.SIGPIPE):
 p=os.fork()
 if p==0:
  signal.signal(sig,signal.SIG_DFL) if sig!=signal.SIGKILL else None
  os.kill(os.getpid(),sig)
  os._exit(99)
 _,status=os.waitpid(p,0)
 out.append([status,128+sig])
print(json.dumps(out))`],{encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
 for(const [raw,expected] of JSON.parse(r.stdout))assert.equal(shellExitStatus(raw),expected);
});
