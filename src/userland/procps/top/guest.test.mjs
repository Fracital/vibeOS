import assert from 'node:assert/strict';
import {test} from 'node:test';
import {run_guest,guest_proc_error} from './guest.ts';
const enc=new TextEncoder();
test('guestSource uses caller-scoped proc IPC for version and batch',async()=>{
 const {ProcKernel}=await import('../../../../wasm/xfce/session-wasm/www/proc-kernel.mjs');
 const kernel=new ProcKernel({programs:{},log:()=>{},system:{bootTime:Date.now()-60000}});
 const pid=kernel.registerPageProcess({argv:['/usr/bin/top'],runtime:'js'});
 let output='',error='',calls=[],reads=[];
 const fs={readFileSync(path){reads.push(path);if(path==='/etc/passwd')return enc.encode('user:x:1000:1000::/home/user:/bin/dsh\n');if(path==='/etc/group')return enc.encode('user:x:1000:\n');throw Error('ENOENT: '+path);},mkdirSync(){},writeFileSync(){throw Error('unexpected write');}};
 const process={pid,argv:['/bin/node','/usr/bin/top','-V'],env:{HOME:'/home/user',TERM:'xterm-256color'},on(){},removeListener(){},stdout:{write:t=>output+=t},stderr:{write:t=>error+=t},exit(){throw Error('unexpected exit');}};
 const ipc={send(m){calls.push(m);assert.ok(!Object.hasOwn(m,'caller'));switch(m.f){case 'vibe.proc.available':return {value:kernel.procAvailable(m.path,m.field,pid)};case 'vibe.proc.read':{const v=kernel.readProc(m.op,m.path,pid);return {value:ArrayBuffer.isView(v)?Array.from(v):v};}case 'tty.isatty':return {value:false};case 'tty.getWinSize':throw Error('batch must not query a non-tty');default:throw Error('unexpected IPC '+m.f);}}};
 try{
  const runtime={require(n){assert.equal(n,'node:fs');return fs;},process,ipc};
  assert.equal(await run_guest(runtime),0,error);assert.match(output,/procps-ng 4\.0\.4/);
  output='';process.argv=['/bin/node','/usr/bin/top','-b','-n1','-w80','-p'+pid];
  assert.equal(await run_guest(runtime),0,error);assert.match(output,/PID USER/);assert.match(output,/top\s*$/);
  assert.ok(calls.some(m=>m.f==='vibe.proc.read'&&m.path==='/proc/uptime'));
  assert.ok(reads.every(p=>!p.startsWith('/proc')));
 }finally{kernel.unregisterPageProcess(pid);}
});

test('native proc IPC uses WASI errno and top reports C strerror text',()=>{
 for(const [n,code,msg] of [[2,'EACCES','Permission denied'],[28,'EINVAL','Invalid argument'],[29,'EIO','Input/output error'],[52,'ENOSYS','Function not implemented'],[63,'EPERM','Operation not permitted'],[71,'ESRCH','No such process']]){
  assert.equal(guest_proc_error(-n),msg);assert.equal(guest_proc_error(code),msg);
 }
 assert.equal(guest_proc_error('EINVAL: kill'),'Invalid argument');
 assert.equal(guest_proc_error('unexpected provider failure'),'unexpected provider failure');
});
