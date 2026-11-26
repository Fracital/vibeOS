import test from 'node:test';import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';import {stat} from 'node:fs/promises';import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){return /^\.\.?\//.test(s)&&!s.endsWith('.ts')?n(s+'.ts',c):n(s,c);}});
const {main}=await import('./privilege-tools.ts');
const native=(p,args)=>{const r=spawnSync(p==='chroot'?'/usr/sbin/chroot':'/usr/bin/'+p,args,{env:{LC_ALL:'C',PATH:'/usr/sbin:/usr/bin:/bin'},encoding:'utf8',argv0:p});return {stdout:r.stdout,stderr:r.stderr,status:r.status};};
const io={stat:async p=>{const s=await stat(p);return {isDirectory:s.isDirectory()};}};
test('privilege utilities native CLI diagnostics without host privilege changes',async()=>{
 for(const n of ['runcon','chcon','chroot','unshare','nsenter','setpriv'])for(const a of ['--help','--version'])assert.deepEqual(await main(n,[a],io),native(n,[a]));
 for(const [n,a] of [['chcon',[]],['chcon',['foo','/vibe-absent-7661']],['chcon',['--reference=/vibe-absent-7661','/no']],['chroot',[]],['chroot',['/vibe-absent-7661']],['chroot',['--skip-chdir','/tmp','true']],['unshare',['--propagation=bad','true']],['unshare',['--setgroups=bad','true']],['nsenter',['--mount']],['nsenter',['--target=bad','--mount']],['setpriv',['--dump','true']],['setpriv',['--clear-groups','--keep-groups','true']],['setpriv',['--regid=123','true']],['setpriv',[]]])assert.deepEqual(await main(n,a,io),native(n,a));
});
test('privilege plans preserve requested changes and refuse unavailable providers',async()=>{
 let plan;const mock={...io,execute:async p=>{plan=p;return {stdout:'',stderr:'',status:7};}};
 assert.equal((await main('unshare',['--map-root-user','--mount-proc','--kill-child','true'],mock)).status,7);assert.deepEqual(plan.options,{'map-root-user':true,'mount-proc':true,'kill-child':true,mount:true,user:true,fork:true});
 assert.equal((await main('nsenter',['-t','42','-m','-p','--','true'],mock)).status,7);assert.deepEqual(plan.options,{target:'42',mount:true,pid:true});
 assert.equal((await main('setpriv',['--regid=123','--clear-groups','--nnp','true'],mock)).status,7);assert.deepEqual(plan.options,{regid:'123','clear-groups':true,nnp:true});
 for(const [n,a] of [['chroot',['/','true']],['runcon',['ctx','true']],['chcon',['ctx','/tmp']],['unshare',['-U','true']],['nsenter',['-t','1','-m','true']],['setpriv',['--nnp','true']]])assert.notEqual((await main(n,a,io)).status,0);
});
