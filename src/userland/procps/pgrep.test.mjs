import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {main} from './pgrep.ts';
const env={LC_ALL:'C',PATH:'/usr/bin:/bin'};
const regex=async (pattern,ignoreCase)=>{
 const flags=['-E','-q',...(ignoreCase?['-i']:[]),'--',pattern];
 const validate=spawnSync('grep',flags,{env,input:''});if(validate.status===2){if(pattern.includes('['))throw Error('Unmatched [, [^, [:, [., or [=');throw Error(validate.stderr.toString().trim().replace(/^grep: /,''));}
 return text=>spawnSync('grep',flags,{env,input:text+'\n'}).status===0;
};
const base={ppid:1,pgrp:2,euid:1000,ruid:1000,rgid:1000,sid:2,tgid:0,start:10n,tty:'pts/0',cmd:'sleep',cmdline:'sleep 10',state:'S',elapsed:10,cgroup:['0::/user'],sigcatch:1n<<9n};
const p=(pid,overrides={})=>({...base,pid,tgid:pid,...overrides});
function provider(processes=[],overrides={}){const sent=[];return {sent,io:{pid:99,pgrp:2,sid:2,argMax:131072,processes:async()=>processes,uid:async n=>n==='dev'?1000:undefined,gid:async n=>n==='dev'?1000:undefined,pidfile:async()=>undefined,namespace:async()=>({ipc:1n,mnt:1n,net:1n,pid:1n,user:1n,uts:1n}),regex,rtMin:34,rtMax:64,signal:async(...args)=>{sent.push(args);},...overrides}};}
test('pkill and pgrep native CLI bytes, no signal delivery',async t=>{
 const cases=[['pkill',['--help']],['pkill',['--version']],['pgrep',['--help']],['pgrep',['--version']],['pkill',[]],['pkill',['-0','-L']],['pkill',['-0','-n','-o']],['pkill',['--signal','BOGUS','--help']],['pkill',['-0','-G','nonexistent-vibeos','-x','none']],['pkill',['-0','-u','nonexistent-vibeos','-x','none']],['pkill',['-0','-P','abc']],['pkill',['-0','-x','vpkillnone']],['pkill',['-0','-c','-x','vpkillnone']],['pkill',['-0','-x','vibeosnonexistentlongname']],['pkill',['-0','-x','[']],['pkill',['-0','-F','/nonexistent-vibeos']],['pkill',['-0','one','two']],['pkill',['-0','--bogus']],['pkill',['-0','-Z']],['pkill',['-0','--nslist','invalid','-x','none']],['pgrep',['-c','-x','vpkillnone']],['pgrep',['-n','-v','sleep']],['pgrep',['-i','-i']],['pkill',['-0','-g','xyz']]];
 for(const [program,args] of cases)await t.test(program+' '+JSON.stringify(args),async()=>{const native=spawnSync(program,args,{env});const {io,sent}=provider();const actual=await main(program,args,io,env);assert.deepEqual(actual,{stdout:native.stdout.toString(),stderr:native.stderr.toString(),status:native.status});assert.equal(sent.length,0);});
});
test('process filters and delivery fixture',async()=>{
 const processes=[p(1,{cmd:'init',cmdline:'/sbin/init',ppid:0}),p(10,{start:5n}),p(11,{start:5n}),p(12,{start:20n}),p(13,{cmd:'node',cmdline:'node sleep',start:30n}),p(14,{euid:2000,tty:'pts/1',sigcatch:0n}),p(99,{ppid:1})];
 for(const [args,stdout] of [[['-x','sleep'],'10\n11\n12\n14\n'],[['-n','-x','sleep'],'12\n'],[['-o','-x','sleep'],'10\n'],[['-f','-x','node sleep'],'13\n'],[['-u','dev','-x','sleep'],'10\n11\n12\n'],[['-G','dev','-t','pts/1','-x','sleep'],'14\n'],[['-a','-d',',','-x','node'],'13 node sleep\n'],[['-v','-x','sleep'],'1\n13\n'],[['-A','-v','-x','sleep'],'13\n'],[['--cgroup','/user','-x','node'],'13\n']]){
  const {io}=provider(processes);assert.deepEqual(await main('pgrep',args,io),{stdout,stderr:'',status:0});
 }
 const {io,sent}=provider(processes);const result=await main('pkill',['-USR1','-H','-e','-q','8','-u','dev','-x','sleep'],io);assert.equal(result.status,0);assert.deepEqual(sent,[[10,10,8],[11,10,8],[12,10,8]]);assert.equal(result.stdout,'sleep killed (pid 10)\nsleep killed (pid 11)\nsleep killed (pid 12)\n');
});
test('native process matching and harmless signal 0 restricted to a private child',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'vibe-pkill-'));const child=spawn('/usr/bin/sleep',['30'],{stdio:'ignore'});
 await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
 t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){const exit=new Promise(r=>child.once('exit',r));child.kill();await exit;}await rm(dir,{recursive:true,force:true});});
 const pid=child.pid,file=join(dir,'pid');await writeFile(file,String(pid)+'\n');const cmd=(await readFile('/proc/'+pid+'/comm','utf8')).trim();const cmdline=(await readFile('/proc/'+pid+'/cmdline','utf8')).replace(/\0$/,'').replace(/\0/g,' ');
 const {io,sent}=provider([p(pid,{ppid:process.pid,cmd,cmdline})],{pid:process.pid,pidfile:async path=>path===file?pid:undefined,signal:async (target,sig)=>{assert.equal(target,pid);assert.equal(sig,0);sent.push([target,sig]);process.kill(target,sig);}});
 for(const [program,args] of [['pgrep',['-F',file,'-x',cmd]],['pgrep',['-F',file,'-a']],['pgrep',['-F',file,'-c']],['pkill',['-0','-F',file,'-x',cmd,'-e']],['pkill',['--signal','0','-F',file,'-c']],['pkill',['-0','-F',file,'-x','vpkillnone']]]){const native=spawnSync(program,args,{env});const actual=await main(program,args,io,env);assert.deepEqual(actual,{stdout:native.stdout.toString(),stderr:native.stderr.toString(),status:native.status});}
 assert.deepEqual(sent,[[pid,0],[pid,0]]);
});
