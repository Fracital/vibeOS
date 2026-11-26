import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,symlink,rm,readFile,readlink,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {main} from './pidof.ts';
const processes=[{pid:10,cmd:'bash',argv:['-bash']},{pid:20,cmd:'sleep',argv:['/usr/bin/sleep','10']},{pid:21,cmd:'sleep',argv:['sleep','10']},{pid:30,cmd:'testscript',argv:['/bin/sh','/tmp/testscript']},{pid:40,cmd:'worker',argv:[]},{pid:50,cmd:'sleep',argv:['sleep 10']},{pid:60,cmd:'sleep',argv:['sleep']}];
const io={pid:1,ppid:20,euid:0,processes:async threads=>threads?[...processes,{pid:61,cmd:'sleep',argv:['sleep']}]:processes,readlink:async(pid,name)=>name==='root'?(pid===60?'/other':'/'):pid===20||pid===21?'/usr/bin/sleep':''};
test('procps source fixtures for argv, exe, scripts, workers, root, thread and omit matching',async()=>{
 for(const [argv,stdout,status] of [[['sleep'],'60 50 21 20\n',0],[['-s','sleep'],'60\n',0],[['-q','sleep'],'',0],[['-c','sleep'],'50 21 20\n',0],[['-t','sleep'],'61 60 50 21 20\n',0],[['-o','%PPID,21;50:60','sleep'],'',1],[['-x','testscript'],'30\n',0],[['testscript'],'',1],[['-w','worker'],'40\n',0],[['worker'],'',1],[['bash','sleep'],'10 60 50 21 20\n',0],[['-S',',','sleep'],'60,50,21,20\n',0],[['/usr/bin/sleep'],'60 21 20\n',0],[[],'',1]]){
  assert.deepEqual(await main(argv,io),{stdout,stderr:'',status});
 }
 assert.equal((await main(['-o','bad','sleep'],io)).stderr,'pidof: illegal omit pid value (bad)!\n\n');
});
test('devbox sysv pidof common subset with private executable and live /proc',async t=>{
 const root=await mkdtemp(join(tmpdir(),'vibe-pidof-'));const name='vpid'+process.pid;const path=join(root,name);await symlink('/usr/bin/sleep',path);
 const child=spawn(path,['20'],{stdio:'ignore'});t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill();await exited;}await rm(root,{recursive:true,force:true});});await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
 const live={pid:process.pid,ppid:process.ppid,euid:process.geteuid(),processes:async()=>{const p=child.pid;return [{pid:p,cmd:(await readFile('/proc/'+p+'/comm','utf8')).trim(),argv:(await readFile('/proc/'+p+'/cmdline','utf8')).split('\0').filter(Boolean)}];},readlink:(pid,name)=>readlink('/proc/'+pid+'/'+name)};
 for(const args of [[name],['-s',name],['-o',String(child.pid),name],['nonexistent-vibe-pidof']]){const native=spawnSync('/usr/bin/pidof',args,{env:{LC_ALL:'C',PATH:'/usr/bin:/bin'}});const actual=await main(args,live);assert.deepEqual(actual,{stdout:native.stdout.toString(),stderr:native.stderr.toString(),status:native.status});}
});

test('procps 4.0.4 built oracle, optional private build',{skip:!process.env.PIDOF_PROCPS_ORACLE},async t=>{
 const oracle=process.env.PIDOF_PROCPS_ORACLE;const root=await mkdtemp(join(tmpdir(),'vibe-pidof-procps-'));const name='vpid'+process.pid;const path=join(root,name);await symlink('/usr/bin/sleep',path);
 const child=spawn(path,['30'],{stdio:'ignore'});t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill();await exited;}await rm(root,{recursive:true,force:true});});await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
 const live={pid:process.pid,ppid:process.ppid,euid:process.geteuid(),processes:async()=>[{pid:child.pid,cmd:(await readFile('/proc/'+child.pid+'/comm','utf8')).trim(),argv:(await readFile('/proc/'+child.pid+'/cmdline','utf8')).split('\0').filter(Boolean)}],readlink:(pid,name)=>readlink('/proc/'+pid+'/'+name)};
 for(const args of [[],['--help'],['--version'],[name],['-s',name],['-q',name],['-c',name],['-x',name],['-w',name],['-t',name],['-S',',',name,name],['--separator=,',name,name],['-o',String(child.pid),name],['-o','bad',name],['-m',name],['-n',name],['--bad'],['-o'],['-?'],['not-a-process-938275']])await t.test(JSON.stringify(args),async()=>{const native=spawnSync(oracle,args,{env:{LC_ALL:'C',PATH:'/usr/bin:/bin'},argv0:'pidof'});const actual=await main(args,live);assert.deepEqual(actual,{stdout:native.stdout.toString(),stderr:native.stderr.toString(),status:native.status});});
});
