import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { registerHooks } from 'node:module';
registerHooks({resolve(s,c,n){try{return n(s,c);}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e;}}});
const {main}=await import('./renice.ts');
const env={LC_ALL:'C',PATH:'/usr/bin:/bin'};
const native=(args)=>{const r=spawnSync('/usr/bin/renice',args,{env,encoding:'utf8',argv0:'renice'});return {stdout:r.stdout,stderr:r.stderr,status:r.status};};
const dead={getpriority:async()=>{throw Error('ESRCH');},setpriority:async()=>{throw Error('ESRCH');},getpwnam:async()=>null};
test('renice native diagnostics',async()=>{for(const args of [[],['--help'],['--version'],['-v'],['-h'],['-n'],['x','123'],['1','-1'],['1','-g','bad'],['1','-u','not-a-vibe-user-999'],['1','-p'],['1','2147483647']])assert.deepEqual(await main(args,dead,env),native(args),JSON.stringify(args));});
test('renice private child, actual kernel priority',async()=>{
 const child=spawn('/usr/bin/sleep',['30'],{stdio:'ignore'});
 try{
  const pid=child.pid;const old=Number(spawnSync('ps',['-o','ni=','-p',String(pid)],{encoding:'utf8'}).stdout.trim());
  const next=Math.min(19,old+1);
  const expected=native([String(next),String(pid)]);
  const io={getpriority:async(w,p)=>{assert.equal(w,0);assert.equal(p,pid);return Number(spawnSync('ps',['-o','ni=','-p',String(p)],{encoding:'utf8'}).stdout.trim());},setpriority:async(w,p,n)=>{assert.equal(w,0);assert.equal(p,pid);assert.equal(native([String(n),String(p)]).status,0);},getpwnam:async()=>null};
  const n2=Math.min(19,next+1);
  assert.deepEqual(await main(['--relative',String(n2-next),String(pid)],io,env),{stdout:expected.stdout.replace('old priority '+old+', new priority '+next,'old priority '+next+', new priority '+n2),stderr:'',status:0});
 }finally{child.kill();}
});
test('priority ABI call order and permission diagnostic',async()=>{
 const calls=[];let priority=4;
 const io={getpriority:async(w,p)=>{calls.push(['get',w,p]);return priority;},setpriority:async(w,p,n)=>{calls.push(['set',w,p,n]);if(n<priority)throw Error('EACCES');priority=n;},getpwnam:async n=>n==='guest'?1000:null};
 assert.equal((await main(['-n','2','-u','guest'],io,{POSIXLY_CORRECT:''})).stdout,'1000 (user ID) old priority 4, new priority 6\n');
 assert.deepEqual(calls,[['get',2,1000],['set',2,1000,6],['get',2,1000]]);
 assert.equal((await main(['-2','-g','3'],io)).stderr,'renice: failed to set priority for 3 (process group ID): Permission denied\n');
});
