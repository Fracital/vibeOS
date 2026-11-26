import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,rm,lstat,writeFile,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){return s==='./common'?n(s+'.ts',c):n(s,c);}});
const {main}=await import('./pathchk.ts');
test('pathchk native portability and filesystem checks',async t=>{
 const root=await mkdtemp(join(tmpdir(),'vibe-pathchk-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await writeFile(join(root,'file'),'x');await symlink('loop',join(root,'loop'));
 const io={lstat:p=>lstat(p.startsWith('/')?p:p===''?'':join(root,p)),pathconf:async(p,key)=>{const dir=p.startsWith('/')?p:join(root,p);const r=spawnSync('/usr/bin/getconf',[key,dir],{env:{LC_ALL:'C'}});if(r.status)throw Object.assign(Error(),{code:'ENOENT'});return Number(r.stdout.toString().trim());}};
 const values=['','-','-name','a/-b','a//b','a b','a?b','a:b','a+b','a@b','a_b','a.b','a'.repeat(14),'a'.repeat(15),('a/'.repeat(127))+'b',('a/'.repeat(128))+'b','file','file/a','loop/a','missing','missing/a','a'.repeat(256),'missing/'+'a'.repeat(256)];
 const cases=[[],['--help'],['--version'],['--bad'],['-x'],['x','-p']];
 for(const flag of [[],['-p'],['-P'],['--portability']])for(const v of values)cases.push([...flag,'--',v]);
 for(let i=0;i<cases.length;i++)await t.test(String(i),async()=>{
  const args=cases[i];const r=spawnSync('/usr/bin/pathchk',args,{env:{LC_ALL:'C'},cwd:root,argv0:'pathchk'});assert.deepEqual(await main(args,io),{stdout:r.stdout.toString(),stderr:r.stderr.toString(),status:r.status});
 });
});
